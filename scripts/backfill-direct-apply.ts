/**
 * Backfill direct apply URL resolution for existing aggregator jobs.
 *
 * Actions:
 * 1. Mark known geo-locked jobs as skipped + archive their drafts (e.g. Wonderdog Canada/USA-only)
 * 2. Run resolveAggregatorApplyUrls() on all remaining unresolved aggregator jobs
 * 3. Print top 10 queued jobs ordered by: direct ATS source first, then score
 *
 * Run: railway run --service web npx tsx scripts/backfill-direct-apply.ts
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../lib/db/schema'
import { eq, inArray, desc, sql, isNotNull, not, and } from 'drizzle-orm'
import { resolveAggregatorApplyUrls, AGGREGATOR_SOURCES, canonicalApplyUrl } from '../lib/jobs/resolve-apply'
import { archiveIneligibleApplications } from '../lib/jobs/archive'

const rawUrl = process.env.DATABASE_URL ?? ''
const publicUrl = rawUrl
  .replace('postgres.railway.internal:5432', 'tokaido.proxy.rlwy.net:34299')
  .replace('@postgres.railway.internal', '@tokaido.proxy.rlwy.net:34299')
const client = postgres(publicUrl, { max: 1, ssl: 'require' })
const db = drizzle(client, { schema })
const { jobs, job_scores } = schema

async function main() {
  // ── 1. Explicit geo-lock fixes based on confirmed user data ──────────────────
  // Wonderdog (WWR source) is Canada + USA only — user confirmed; WWR RSS showed "Anywhere" (wrong).
  const knownGeoLocked = ['Wonderdog']
  const geoLocked = await db
    .select({ id: jobs.id, company_name: jobs.company_name, title: jobs.title })
    .from(jobs)
    .where(and(
      inArray(jobs.company_name, knownGeoLocked),
      inArray(jobs.source, AGGREGATOR_SOURCES),
    ))

  if (geoLocked.length) {
    const ids = geoLocked.map(j => j.id)
    await db.update(jobs)
      .set({ status: 'skipped', remote_eligible: false })
      .where(inArray(jobs.id, ids))
    const archived = await archiveIneligibleApplications(db, ids)
    console.log(`\nGeo-locked (confirmed): ${geoLocked.length} job(s), archived ${archived} draft(s)`)
    for (const j of geoLocked) console.log(`  → ${j.company_name} — ${j.title}`)
  } else {
    console.log('\nNo confirmed geo-locked jobs to fix')
  }

  // ── 2. Resolve direct apply URLs for all unresolved aggregator jobs ──────────
  console.log('\nResolving direct apply URLs for aggregator jobs...')
  const { resolved, noApply, geoSkipped } = await resolveAggregatorApplyUrls(db)
  console.log(`  Resolved: ${resolved} | no_direct_apply: ${noApply} | geo-locked by description: ${geoSkipped}`)

  // ── 3. Report top 10 queued jobs ─────────────────────────────────────────────
  // Priority: ATS-source jobs first (direct apply guaranteed), then by score DESC
  const queued = await db
    .select({
      id:                  jobs.id,
      company_name:        jobs.company_name,
      title:               jobs.title,
      source:              jobs.source,
      apply_url:           jobs.apply_url,
      direct_apply_url:    jobs.direct_apply_url,
      direct_apply_source: jobs.direct_apply_source,
      location:            jobs.location,
    })
    .from(jobs)
    .where(eq(jobs.status, 'queued'))

  const scoreRows = await db
    .select({ job_id: job_scores.job_id, fit_score: job_scores.fit_score })
    .from(job_scores)
  const scoreMap = new Map(scoreRows.map(r => [r.job_id, r.fit_score ?? 0]))

  // Sort: ATS-source first (→ score 20 bonus), then by fit score
  const sorted = queued
    .map(j => ({
      ...j,
      fit_score: scoreMap.get(j.id) ?? 0,
      canonical: canonicalApplyUrl({ source: j.source, apply_url: j.apply_url, direct_apply_url: j.direct_apply_url }),
      isAts: !AGGREGATOR_SOURCES.includes(j.source),
    }))
    .filter(j => j.canonical)  // only jobs with a usable apply URL
    .sort((a, b) => {
      if (a.isAts !== b.isAts) return a.isAts ? -1 : 1
      return b.fit_score - a.fit_score
    })

  console.log(`\nTop 10 queued jobs (with direct apply URL):`)
  console.log('─'.repeat(110))
  console.log('  #  Score  Company                         Title                                      Source      Apply URL')
  console.log('─'.repeat(110))
  for (const [i, j] of sorted.slice(0, 10).entries()) {
    const rank    = String(i + 1).padStart(3)
    const score   = String(j.fit_score).padStart(5)
    const company = j.company_name.padEnd(31).slice(0, 31)
    const title   = j.title.padEnd(42).slice(0, 42)
    const source  = (j.direct_apply_source ?? j.source).padEnd(11).slice(0, 11)
    const url     = j.canonical?.slice(0, 60) ?? ''
    console.log(`${rank}  ${score}  ${company}  ${title}  ${source}  ${url}`)
  }

  // Also log queued count by source
  const bySrc = new Map<string, number>()
  for (const j of queued) {
    const s = j.source
    bySrc.set(s, (bySrc.get(s) ?? 0) + 1)
  }
  const withApply = sorted.length
  console.log(`\nQueued: ${queued.length} total, ${withApply} with usable apply URL`)
  for (const [src, cnt] of [...bySrc.entries()].sort()) console.log(`  ${src}: ${cnt}`)

  await client.end()
  process.exit(0)
}

main().catch(e => { console.error(e); process.exit(1) })
