/**
 * One-shot profile bootstrap + admin action endpoint.
 * Protected by CRON_SECRET. Destructive actions also require a logged-in session.
 */
import { db } from '@/lib/db'
import { profile, companies, jobs, job_scores } from '@/lib/db/schema'
import { eq, inArray, sql, desc, isNull } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { cronSecretValid } from '@/lib/auth/cron-secret'
import { classifyRemoteEligibility, passesPreFilter } from '@/lib/jobs/classify'

export async function POST(req: NextRequest) {
  if (!cronSecretValid(req.headers.get('x-cron-secret'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const body = await req.json().catch(() => ({}))

  // ── action=job-stats → read-only stats (CRON_SECRET only) ─────────────────
  if (body.action === 'job-stats') {
    const [{ total }] = await db.select({ total: sql<number>`count(*)` }).from(jobs)
    const [{ newJobs }] = await db.select({ newJobs: sql<number>`count(*) filter (where status = 'new')` }).from(jobs)
    const [{ remoteYes }] = await db.select({ remoteYes: sql<number>`count(*) filter (where remote_eligible = true)` }).from(jobs)
    const [{ remoteNo }] = await db.select({ remoteNo: sql<number>`count(*) filter (where remote_eligible = false)` }).from(jobs)
    const [{ remoteNull }] = await db.select({ remoteNull: sql<number>`count(*) filter (where remote_eligible is null)` }).from(jobs)
    const [{ scored }] = await db.select({ scored: sql<number>`count(*)` }).from(job_scores)
    const sample = await db.select({
      id: jobs.id, company: jobs.company_name, title: jobs.title,
      location: jobs.location, remote: jobs.remote_eligible, source: jobs.source,
      status: jobs.status, posted_at: jobs.posted_at,
    }).from(jobs).where(eq(jobs.status, 'new')).orderBy(sql`random()`).limit(10)
    return NextResponse.json({
      ok: true, total: Number(total), new: Number(newJobs),
      remote_yes: Number(remoteYes), remote_no: Number(remoteNo), remote_unclear: Number(remoteNull),
      scored: Number(scored), sample,
    })
  }

  // ── Destructive actions: require CRON_SECRET AND session ──────────────────
  const DESTRUCTIVE = ['purge-companies', 'repair-tokens']
  if (DESTRUCTIVE.includes(body.action)) {
    const session = await getSession()
    if (!session.authenticated) {
      return NextResponse.json({ error: 'Unauthorized: session required for destructive actions' }, { status: 401 })
    }
  }

  // action=purge-companies → wipe companies table and re-add unique constraint
  if (body.action === 'purge-companies') {
    await db.execute(sql`UPDATE jobs SET company_id = null WHERE company_id IS NOT NULL`)
    await db.execute(sql`DELETE FROM companies`)
    await db.execute(sql`ALTER TABLE companies DROP CONSTRAINT IF EXISTS companies_name_unique`)
    await db.execute(sql`ALTER TABLE companies ADD CONSTRAINT companies_name_unique UNIQUE(name)`)
    const [{ total }] = await db.select({ total: sql<number>`count(*)` }).from(companies)
    return NextResponse.json({ ok: true, action: 'purge-companies', companies_remaining: Number(total) })
  }

  // action=repair-tokens → fix ATS types and deactivate dead companies
  if (body.action === 'repair-tokens') {
    const typeFixes: Array<[string, string]> = [
      ['Cloudinary', 'lever'], ['LogRocket', 'lever'],
      ['Cohere', 'ashby'], ['Zapier', 'ashby'], ['Buffer', 'ashby'],
      ['Coinbase', 'greenhouse'], ['Robinhood', 'greenhouse'], ['Square / Block', 'greenhouse'],
      ['Loom', 'ashby'], ['Preply', 'ashby'],
      ['Trendyol', 'lever'], ['Dream Games', 'lever'], ['Spotify', 'lever'],
    ]
    for (const [name, ats_type] of typeFixes) {
      await db.update(companies).set({ ats_type } as Partial<typeof companies.$inferInsert>).where(eq(companies.name, name))
    }
    const deadNames = [
      'Automattic','Zendesk','Notion','Miro','Sentry','Confluent','dbt Labs','Airbyte',
      'Render','1Password','Deel','Rippling','HashiCorp','DigitalOcean','Stytch','Monday.com',
      'FullStory','Hotjar','Heap','Help Scout','Front','Shopify','Coda','Weaviate','Pinecone',
      'Hugging Face','Weights & Biases','Qdrant','Mistral AI','Oyster','Multiplier','Workable',
      'Personio','Klarna','Revolut','Starling Bank','Plaid','Alan','Treatwell','Factorial',
      'Lottie Files','Hygraph','Prismic','Retool','Brainly','Turnitin',
      'Getir','Peak Games','Midas','Yemeksepeti','Colendi','iyzico','Craftgate','Commencis',
      'Armut','Jotform','Delivery Hero Turkey','Logiwa','Prisync','Good Job Games','Zynga Turkey',
      'Meta','Booking.com','Expedia','Trivago','Delivery Hero','Zalando','TeamViewer',
      'Criteo','Leboncoin','Uber','SoundCloud','Canva','Atlassian',
      'Doist','Whimsical','Maze','Pitch','Remote First Capital','Printful',
      'Liveblocks','PlanetScale','Neon','Turso','Fly.io','PropelAuth','Loops','Turntable',
      'PostHog',
    ]
    await db.update(companies).set({ is_active: false }).where(inArray(companies.name, deadNames))
    const [{ active }] = await db.select({ active: sql<number>`count(*) filter (where is_active)` }).from(companies)
    const [{ inactive }] = await db.select({ inactive: sql<number>`count(*) filter (where not is_active)` }).from(companies)
    return NextResponse.json({ ok: true, action: 'repair-tokens', active_companies: Number(active), inactive_companies: Number(inactive) })
  }

  // action=backfill-company-ids → match null company_id jobs to companies by name
  if (body.action === 'backfill-company-ids') {
    const allCompanies = await db.select({ id: companies.id, name: companies.name }).from(companies)
    const companyByName = new Map(allCompanies.map(c => [c.name.toLowerCase().trim(), c.id]))

    const nullJobs = await db
      .select({ id: jobs.id, company_name: jobs.company_name })
      .from(jobs)
      .where(isNull(jobs.company_id))

    const updates: Array<{ id: string; cid: string }> = []
    const unmatchedNames = new Set<string>()

    for (const job of nullJobs) {
      const cid = companyByName.get(job.company_name.toLowerCase().trim())
      if (cid) {
        updates.push({ id: job.id, cid })
      } else {
        unmatchedNames.add(job.company_name)
      }
    }

    // Apply in batches of 100
    for (let i = 0; i < updates.length; i += 100) {
      await Promise.all(
        updates.slice(i, i + 100).map(({ id, cid }) =>
          db.update(jobs).set({ company_id: cid }).where(eq(jobs.id, id))
        )
      )
    }

    // Turkish company jobs count (after backfill)
    const [{ turkishJobs }] = await db
      .select({ turkishJobs: sql<number>`count(*)` })
      .from(jobs)
      .innerJoin(companies, eq(jobs.company_id, companies.id))
      .where(eq(companies.is_turkish, true))

    // Turkish-location jobs by remote_eligible state
    const trLocPattern = sql`lower(location) ~ '(turkey|türkiye|istanbul|ankara|izmir)'`
    const [{ trYes }]   = await db.select({ trYes:   sql<number>`count(*) filter (where remote_eligible = true)`  }).from(jobs).where(trLocPattern)
    const [{ trNo }]    = await db.select({ trNo:    sql<number>`count(*) filter (where remote_eligible = false)` }).from(jobs).where(trLocPattern)
    const [{ trNull }]  = await db.select({ trNull:  sql<number>`count(*) filter (where remote_eligible is null)` }).from(jobs).where(trLocPattern)

    // Pre-filter pass among Turkish-location jobs
    const trJobs = await db.select({ title: jobs.title, remote_eligible: jobs.remote_eligible, posted_at: jobs.posted_at })
      .from(jobs).where(trLocPattern)
    const trPreFilter = trJobs.filter(j => passesPreFilter(j)).length

    return NextResponse.json({
      ok: true, action: 'backfill-company-ids',
      matched: updates.length,
      unmatched: unmatchedNames.size,
      top_unmatched: [...unmatchedNames].slice(0, 20),
      turkish_company_jobs: Number(turkishJobs),
      turkish_location_jobs: { yes: Number(trYes), no: Number(trNo), unclear: Number(trNull), pre_filter_pass: trPreFilter },
    })
  }

  // action=classify-jobs → re-classify remote_eligible for all jobs
  if (body.action === 'classify-jobs') {
    const allJobs = await db.select({
      id: jobs.id, location: jobs.location, source: jobs.source,
      title: jobs.title, remote_eligible: jobs.remote_eligible, posted_at: jobs.posted_at,
    }).from(jobs)

    let yes = 0, no = 0, unclear = 0, preFilterPass = 0
    const bySource: Record<string, number> = {}
    let turkishJobs = 0
    const preFilterSample: Array<{ title: string; company?: string; location: string | null }> = []

    // Batch updates
    const updates: Array<{ id: string; val: boolean | null }> = []
    for (const job of allJobs) {
      const newVal = classifyRemoteEligibility(job.location, job.source)
      updates.push({ id: job.id, val: newVal })
      if (newVal === true) yes++
      else if (newVal === false) no++
      else unclear++
    }

    // Apply updates in batches of 100
    for (let i = 0; i < updates.length; i += 100) {
      const batch = updates.slice(i, i + 100)
      await Promise.all(batch.map(({ id, val }) =>
        db.update(jobs).set({ remote_eligible: val }).where(eq(jobs.id, id))
      ))
    }

    // Post-classification: compute pre-filter counts
    const updatedJobs = await db.select({
      id: jobs.id, title: jobs.title, company_name: jobs.company_name,
      location: jobs.location, source: jobs.source,
      remote_eligible: jobs.remote_eligible, posted_at: jobs.posted_at,
      is_turkish: companies.is_turkish,
    }).from(jobs).leftJoin(companies, eq(jobs.company_id, companies.id))

    for (const job of updatedJobs) {
      const passes = passesPreFilter({
        title: job.title,
        remote_eligible: job.remote_eligible,
        posted_at: job.posted_at,
      })
      if (passes) {
        preFilterPass++
        const src = job.source ?? 'unknown'
        bySource[src] = (bySource[src] ?? 0) + 1
        if (preFilterSample.length < 15) {
          preFilterSample.push({ title: job.title, company: job.company_name, location: job.location })
        }
      }
      if (job.is_turkish) turkishJobs++
    }

    return NextResponse.json({
      ok: true, action: 'classify-jobs',
      remote_yes: yes, remote_no: no, remote_unclear: unclear,
      pre_filter_pass: preFilterPass,
      turkish_company_jobs: turkishJobs,
      by_source: bySource,
      sample_15: preFilterSample,
    })
  }

  // ── Profile bootstrap (read-only check + insert) ──────────────────────────
  const existing = await db.select({ id: profile.id }).from(profile).limit(1)
  if (existing[0]) {
    return NextResponse.json({ ok: true, skipped: true, message: 'Profile already exists', id: existing[0].id })
  }

  const inserted = await db.insert(profile).values({ ...body, updated_at: new Date() }).returning({ id: profile.id })
  return NextResponse.json({ ok: true, id: inserted[0].id })
}
