/**
 * backfill-fixes.ts — apply DB changes for the current bug fixes:
 * 1. Clear zero-width-only canary flags (those are NOT canaries)
 * 2. Apply one-per-company rule to queued jobs (keep highest score, rest → same_company_hold)
 * 3. Report new canary count and pre-filter count
 *
 * Run: railway run --service web npx tsx scripts/backfill-fixes.ts
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../lib/db/schema'
import { eq, and, sql, isNotNull, desc, inArray } from 'drizzle-orm'
import { passesPreFilter } from '../lib/jobs/classify'

const rawUrl = process.env.DATABASE_URL ?? ''
const publicUrl = rawUrl
  .replace('postgres.railway.internal:5432', 'tokaido.proxy.rlwy.net:34299')
  .replace('@postgres.railway.internal', '@tokaido.proxy.rlwy.net:34299')
const client = postgres(publicUrl, { max: 1, ssl: 'require' })
const db = drizzle(client, { schema })
const { jobs, job_scores, applications } = schema

async function main() {
  // ── 1. Clear zero-width-only canary flags ─────────────────────────────────
  const cleared = await db.update(jobs)
    .set({ ai_canary: false, canary_snippet: null })
    .where(eq(jobs.canary_snippet, '<zero-width characters detected>'))
    .returning({ id: jobs.id })
  console.log(`\nCleared ${cleared.length} zero-width-only canary flags`)

  // ── 2. Report new canary counts ───────────────────────────────────────────
  const [[{ ct }], [{ cf }], [{ cn }]] = await Promise.all([
    db.select({ ct: sql<number>`count(*)::int` }).from(jobs).where(eq(jobs.ai_canary, true)),
    db.select({ cf: sql<number>`count(*)::int` }).from(jobs).where(eq(jobs.ai_canary, false)),
    db.select({ cn: sql<number>`count(*)::int` }).from(jobs).where(sql`${jobs.ai_canary} IS NULL`),
  ])
  console.log(`\nCanary counts: true=${ct}  false=${cf}  null=${cn}`)

  // 5 examples of remaining true canaries
  const exs = await db
    .select({ co: jobs.company_name, sn: jobs.canary_snippet }).from(jobs)
    .where(and(eq(jobs.ai_canary, true), isNotNull(jobs.canary_snippet))).limit(5)
  console.log('Examples:')
  for (const e of exs) console.log(`  "${e.sn}" — ${e.co}`)

  // ── 3. One-per-company: enforce on existing queued jobs ───────────────────
  // Get all queued jobs with scores, grouped by company
  const queuedJobs = await db
    .select({
      id: jobs.id,
      company_name: jobs.company_name,
      fit_score: job_scores.fit_score,
    })
    .from(jobs)
    .leftJoin(job_scores, eq(jobs.id, job_scores.job_id))
    .where(eq(jobs.status, 'queued'))
    .orderBy(desc(job_scores.fit_score))

  // Group by company (lowercased), keep highest score (first due to desc order)
  const bestByCompany = new Map<string, string>()  // company → best job id
  const toHold: string[] = []

  for (const j of queuedJobs) {
    const key = j.company_name.toLowerCase()
    if (!bestByCompany.has(key)) {
      bestByCompany.set(key, j.id)
    } else {
      toHold.push(j.id)
    }
  }

  if (toHold.length > 0) {
    await db.update(jobs).set({ status: 'same_company_hold' })
      .where(inArray(jobs.id, toHold))
    console.log(`\nMoved ${toHold.length} jobs to same_company_hold (kept best per company)`)
    // Show examples
    for (const id of toHold.slice(0, 5)) {
      const j = queuedJobs.find(q => q.id === id)
      if (j) console.log(`  held: ${j.company_name} (score=${j.fit_score})`)
    }
  } else {
    console.log('\nNo duplicate-company queued jobs found')
  }

  // ── 4. Report new queued count ────────────────────────────────────────────
  const [[{ qc }]] = await Promise.all([
    db.select({ qc: sql<number>`count(*)::int` }).from(jobs).where(eq(jobs.status, 'queued')),
  ])
  console.log(`\nQueued jobs after dedup: ${qc}`)

  // ── 5. New pre-filter count ───────────────────────────────────────────────
  const allJobs = await db
    .select({ title: jobs.title, remote_eligible: jobs.remote_eligible, posted_at: jobs.posted_at, source: jobs.source, first_seen_at: jobs.first_seen_at })
    .from(jobs)
  const passed = allJobs.filter(j => passesPreFilter({
    title: j.title,
    remote_eligible: j.remote_eligible ?? null,
    posted_at: j.posted_at ?? null,
    source: j.source,
    first_seen_at: j.first_seen_at ?? null,
  }))
  console.log(`\nPre-filter pass count (with new title rules): ${passed.length} / ${allJobs.length}`)

  await client.end()
  process.exit(0)
}

main().catch(e => { console.error(e); process.exit(1) })
