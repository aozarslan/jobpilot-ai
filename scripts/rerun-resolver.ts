/**
 * Re-run the direct apply URL resolver after fixing validation rules.
 *
 * This script:
 * 1. Finds all queued/drafted jobs whose current direct_apply_url has a board token
 *    that doesn't match the company (aggregator board contamination).
 * 2. Clears those invalid direct_apply_urls.
 * 3. Re-runs resolveAggregatorApplyUrls().
 * 4. Marks Platform.sh / Upsun jobs as no_direct_apply (known wrong-board contamination).
 * 5. Reports every changed or removed URL.
 *
 * Run: tsx --env-file=.env.local scripts/rerun-resolver.ts
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../lib/db/schema'
import { eq, inArray, and, isNotNull, sql } from 'drizzle-orm'
import { resolveAggregatorApplyUrls, AGGREGATOR_SOURCES, boardTokenMatchesCompany } from '../lib/jobs/resolve-apply'

const rawUrl = process.env.DATABASE_URL ?? ''
const publicUrl = rawUrl
  .replace('postgres.railway.internal:5432', 'tokaido.proxy.rlwy.net:34299')
  .replace('@postgres.railway.internal', '@tokaido.proxy.rlwy.net:34299')
const client = postgres(publicUrl, { max: 1, ssl: 'require' })
const db = drizzle(client, { schema })
const { jobs } = schema

async function main() {
  console.log('=== Direct Apply URL Resolver Re-run ===\n')

  // ── 1. Find aggregator jobs with invalid direct_apply_url ────────────────────
  const withUrls = await db
    .select({ id: jobs.id, company_name: jobs.company_name, title: jobs.title,
               direct_apply_url: jobs.direct_apply_url, status: jobs.status })
    .from(jobs)
    .where(
      and(
        inArray(jobs.source, AGGREGATOR_SOURCES),
        inArray(jobs.status, ['queued', 'drafted', 'new']),
        isNotNull(jobs.direct_apply_url),
      )
    )

  const invalidUrls: typeof withUrls = []
  for (const j of withUrls) {
    if (!boardTokenMatchesCompany(j.direct_apply_url!, j.company_name)) {
      invalidUrls.push(j)
    }
  }

  if (invalidUrls.length === 0) {
    console.log('No invalid direct_apply_urls found in aggregator jobs.')
  } else {
    console.log(`Found ${invalidUrls.length} job(s) with invalid direct_apply_url (board token mismatch):`)
    for (const j of invalidUrls) {
      console.log(`  CLEAR: ${j.company_name} — ${j.title}`)
      console.log(`         was: ${j.direct_apply_url}`)
      await db.update(jobs)
        .set({ direct_apply_url: null, direct_apply_source: null })
        .where(eq(jobs.id, j.id))
    }
    console.log()
  }

  // ── 2. Platform.sh / Upsun: force no_direct_apply (confirmed contamination) ──
  const platformJobs = await db
    .select({ id: jobs.id, company_name: jobs.company_name, title: jobs.title, status: jobs.status })
    .from(jobs)
    .where(
      and(
        inArray(jobs.status, ['queued', 'new', 'scored']),
        sql`lower(${jobs.company_name}) IN ('platform.sh', 'upsun')`
      )
    )

  if (platformJobs.length > 0) {
    console.log(`Removing ${platformJobs.length} Platform.sh/Upsun job(s) from queue:`)
    for (const j of platformJobs) {
      console.log(`  → ${j.company_name} — ${j.title} (was: ${j.status})`)
      await db.update(jobs)
        .set({ status: 'no_direct_apply', direct_apply_url: null, direct_apply_source: null })
        .where(eq(jobs.id, j.id))
    }
    console.log()
  } else {
    console.log('No Platform.sh/Upsun queued jobs found.\n')
  }

  // ── 3. Re-run resolver ────────────────────────────────────────────────────────
  console.log('Re-running resolveAggregatorApplyUrls()...')
  const { resolved, noApply, geoSkipped } = await resolveAggregatorApplyUrls(db)
  console.log(`  Resolved: ${resolved} | no_direct_apply: ${noApply} | geo-locked: ${geoSkipped}\n`)

  // ── 4. Report current queue ───────────────────────────────────────────────────
  const queue = await db.execute(sql`
    SELECT j.company_name, j.title, j.status, j.direct_apply_url, j.direct_apply_source,
           js.fit_score, js.eligible_from_turkey
    FROM jobs j
    LEFT JOIN job_scores js ON js.job_id = j.id
    WHERE j.status = 'queued'
      AND js.fit_score >= 50
      AND js.eligible_from_turkey IN ('yes', 'likely')
    ORDER BY js.fit_score DESC
    LIMIT 15
  `) as unknown as {
    company_name: string; title: string; status: string
    direct_apply_url: string | null; direct_apply_source: string | null
    fit_score: number; eligible_from_turkey: string
  }[]

  console.log(`Current queue (${queue.length} job(s)):`)
  console.log('─'.repeat(100))
  for (const j of queue) {
    const score = String(j.fit_score ?? '?').padStart(3)
    const company = j.company_name.padEnd(25).slice(0, 25)
    const title = j.title.padEnd(40).slice(0, 40)
    const url = (j.direct_apply_url ?? '(no direct url)').slice(0, 55)
    console.log(`  ${score}  ${company}  ${title}  ${url}`)
  }
  if (queue.length === 0) console.log('  (empty)')

  await client.end()
  process.exit(0)
}

main().catch(e => { console.error(e); process.exit(1) })
