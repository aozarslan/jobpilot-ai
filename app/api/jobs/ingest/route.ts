import { db } from '@/lib/db'
import { companies, jobs, logs } from '@/lib/db/schema'
import { eq, isNotNull, ne, and } from 'drizzle-orm'
import { getSession } from '@/lib/auth/session'
import { NextRequest, NextResponse } from 'next/server'
import { fetchGreenhouseJobs } from '@/lib/ats/greenhouse'
import { fetchLeverJobs } from '@/lib/ats/lever'
import { fetchAshbyJobs } from '@/lib/ats/ashby'
import { fetchRemotiveJobs } from '@/lib/ats/remotive'
import { fetchRemoteOKJobs } from '@/lib/ats/remoteok'
import { fetchHimalayasJobs } from '@/lib/ats/himalayas'
import { fetchWWRJobs } from '@/lib/ats/wwr'
import { fetchSmartRecruitersJobs } from '@/lib/ats/smartrecruiters'
import { fetchWorkableJobs } from '@/lib/ats/workable'
import { fetchRecruiteeJobs } from '@/lib/ats/recruitee'
import { fetchTeamtailorJobs } from '@/lib/ats/teamtailor'
import { classifyRemoteEligibility } from '@/lib/jobs/classify'
import { resolveAggregatorApplyUrls } from '@/lib/jobs/resolve-apply'

// Can be triggered by cron (with CRON_SECRET) or by an authenticated user
export async function POST(req: NextRequest) {
  const cronSecret = req.headers.get('x-cron-secret')
  if (cronSecret !== process.env.CRON_SECRET) {
    const session = await getSession()
    if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const startedAt = Date.now()
  let totalInserted = 0
  let totalSkipped = 0
  const errors: string[] = []

  // Build company name → id map for aggregate source matching
  const allCompanies = await db
    .select({ id: companies.id, name: companies.name })
    .from(companies)
  const companyByName = new Map(allCompanies.map(c => [c.name.toLowerCase().trim(), c.id]))

  // ── 1. Fetch aggregate sources (no per-company token) ──────────────────────
  const aggregateSources = [
    { name: 'remotive',  fn: fetchRemotiveJobs },
    { name: 'remoteok',  fn: fetchRemoteOKJobs },
    { name: 'himalayas', fn: fetchHimalayasJobs },
    { name: 'wwr',       fn: fetchWWRJobs },
  ]

  for (const { name, fn } of aggregateSources) {
    try {
      const jobList = await fn()
      const { inserted, skipped } = await upsertJobs(jobList, null, companyByName)
      totalInserted += inserted
      totalSkipped  += skipped
    } catch (err) {
      const msg = `${name}: ${(err as Error).message}`
      errors.push(msg)
      console.error(msg)
    }
  }

  // ── 2. Fetch per-company ATS sources ──────────────────────────────────────
  const companyList = await db
    .select({ id: companies.id, name: companies.name, ats_type: companies.ats_type, ats_board_token: companies.ats_board_token })
    .from(companies)
    .where(and(eq(companies.is_active, true), ne(companies.ats_type, 'manual'), isNotNull(companies.ats_board_token)))

  const atsFetchers: Record<string, (name: string, token: string) => Promise<unknown[]>> = {
    greenhouse:       fetchGreenhouseJobs,
    lever:            fetchLeverJobs,
    ashby:            fetchAshbyJobs,
    smartrecruiters:  fetchSmartRecruitersJobs,
    workable:         fetchWorkableJobs,
    recruitee:        fetchRecruiteeJobs,
    teamtailor:       fetchTeamtailorJobs,
  }

  const CONCURRENCY = 10
  for (let i = 0; i < companyList.length; i += CONCURRENCY) {
    const batch = companyList.slice(i, i + CONCURRENCY)
    await Promise.allSettled(batch.map(async company => {
      const fetcher = atsFetchers[company.ats_type]
      if (!fetcher) return
      try {
        const jobList = await fetcher(company.name, company.ats_board_token!)
        // Pass company.id directly — no need for name lookup for ATS sources
        const { inserted, skipped } = await upsertJobs(jobList as JobRow[], company.id, companyByName)
        totalInserted += inserted
        totalSkipped  += skipped
        await db.update(companies).set({ last_checked_at: new Date() }).where(eq(companies.id, company.id))
      } catch (err) {
        const msg = `${company.name} (${company.ats_type}/${company.ats_board_token}): ${(err as Error).message}`
        errors.push(msg)
      }
    }))
  }

  // ── 3. Resolve direct apply URLs for all unresolved aggregator jobs ──────────
  // Runs after every ingest so new jobs immediately get classified as resolved or no_direct_apply.
  const { resolved: resolvedApply, noApply, geoSkipped } = await resolveAggregatorApplyUrls(db)

  const duration = Date.now() - startedAt

  await db.insert(logs).values({
    event_type:  'ingest',
    source:      'cron',
    status:      errors.length === 0 ? 'success' : 'warning',
    message:     `Inserted ${totalInserted}, skipped ${totalSkipped}. Direct apply resolved: ${resolvedApply}, no_direct_apply: ${noApply}, geo-locked: ${geoSkipped}. ${errors.length} source errors.`,
    metadata:    { totalInserted, totalSkipped, resolvedApply, noApply, geoSkipped, errors, durationMs: duration },
  })

  return NextResponse.json({ ok: true, inserted: totalInserted, skipped: totalSkipped, resolvedApply, noApply, geoSkipped, errors, durationMs: duration })
}

type JobRow = {
  company_name: string; title: string; location: string
  remote_eligible: boolean | null; employment_type: string
  description: string; apply_url: string; external_id: string
  source: string; posted_at: string | null
  salary_min?: number | null; salary_max?: number | null; salary_currency?: string
}

/** Strip "CompanyName: " prefix that some aggregators include in titles. */
function normalizeJobTitle(title: string): string {
  return title.replace(/^[^:]+:\s*/, '').trim()
}

async function upsertJobs(
  jobList: JobRow[],
  companyId: string | null,
  companyByName: Map<string, string>
): Promise<{ inserted: number; skipped: number }> {
  if (!jobList.length) return { inserted: 0, skipped: 0 }

  // Deduplicate within this batch by (company_name, normalized_title)
  // — catches the same job appearing in multiple WWR categories
  const seenKeys = new Set<string>()
  const dedupedList: JobRow[] = []
  for (const j of jobList) {
    const key = `${j.company_name.toLowerCase().trim()}::${normalizeJobTitle(j.title).toLowerCase()}`
    if (!seenKeys.has(key)) {
      seenKeys.add(key)
      dedupedList.push({ ...j, title: normalizeJobTitle(j.title) })
    }
  }

  let inserted = 0
  let skipped  = 0

  for (let i = 0; i < dedupedList.length; i += 50) {
    const batch = dedupedList.slice(i, i + 50).map(j => {
      // Resolve company_id: use explicit id (ATS), or fall back to name lookup (aggregate)
      const resolvedCompanyId = companyId ?? companyByName.get(j.company_name.toLowerCase().trim()) ?? null

      // Always classify remote_eligible with our rules (overrides ATS-provided value)
      const classifiedRemote = classifyRemoteEligibility(j.location ?? null, j.source)

      return {
        ...j,
        posted_at:      j.posted_at ? new Date(j.posted_at) : null,
        first_seen_at:  new Date(),  // always set to current time on ingest
        company_id:     resolvedCompanyId,
        remote_eligible: classifiedRemote,
        status:         'new',
      }
    })

    const result = await db.insert(jobs).values(batch).onConflictDoNothing().returning({ id: jobs.id })
    const rowsInserted = result.length
    inserted += rowsInserted
    skipped  += batch.length - rowsInserted
  }

  return { inserted, skipped }
}
