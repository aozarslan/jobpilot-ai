/**
 * Revert ATS jobs wrongly set to no_direct_apply by the old dedup-titles.ts script.
 *
 * Problem: the old dedup script used (company_name, title) as the duplicate key and
 * demoted ALL but one row per group. This was wrong: two ATS jobs with identical
 * titles but different external_ids (different locations / teams) are not duplicates.
 *
 * Correct rule: only demote aggregator rows when an ATS row exists in the same group.
 *
 * Restore condition: ATS-sourced row where status='no_direct_apply' AND another ATS
 * row with the same (company_name, title) is NOT no_direct_apply (the kept winner).
 *
 * Run: railway run --service web -- npx tsx scripts/revert-bad-dedup.ts
 *  OR: tsx --env-file=.env.local scripts/revert-bad-dedup.ts  (needs public DATABASE_URL)
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../lib/db/schema'
import { sql } from 'drizzle-orm'

const AGGREGATOR_SOURCES = ['wwr', 'remoteok', 'remotive', 'himalayas']

function getDbUrl(): string {
  const raw = process.env.DATABASE_URL ?? ''
  const pub = process.env.DATABASE_PUBLIC_URL ?? ''

  if (!raw.includes('railway.internal')) return raw || (pub || '')

  // DATABASE_URL is internal — try alternatives in order:
  // 1. DATABASE_PUBLIC_URL (set manually in .env.local)
  if (pub) return pub

  // 2. Construct from Railway's TCP proxy env vars (available via `railway run --service Postgres`)
  const proxyHost = process.env.RAILWAY_TCP_PROXY_DOMAIN
  const proxyPort = process.env.RAILWAY_TCP_PROXY_PORT
  const pgUser    = process.env.PGUSER
  const pgPass    = process.env.PGPASSWORD
  const pgDb      = process.env.PGDATABASE
  if (proxyHost && proxyPort && pgUser && pgPass && pgDb) {
    return `postgresql://${pgUser}:${encodeURIComponent(pgPass)}@${proxyHost}:${proxyPort}/${pgDb}`
  }

  console.error(
    'DATABASE_URL is a Railway-internal host. Options:\n' +
    '  (a) Set DATABASE_URL=<DATABASE_PUBLIC_URL value> in .env.local\n' +
    '  (b) railway run --service Postgres -- npx tsx scripts/revert-bad-dedup.ts'
  )
  process.exit(1)
}

async function main() {
  const dbUrl = getDbUrl()
  const client = postgres(dbUrl, { max: 1, ssl: 'require' })
  const db = drizzle(client, { schema })
  const { jobs } = schema

  console.log('=== Revert Bad Dedup ===\n')

  // Find ATS-sourced rows currently no_direct_apply that share (company_name, title)
  // with at least one ATS row that is NOT no_direct_apply.
  // These are the wrongly demoted "loser" rows.
  const aggSrcList = AGGREGATOR_SOURCES.map(s => `'${s}'`).join(', ')

  const toRestore = await db.execute(sql`
    SELECT j.id, j.company_name, j.title, j.source, j.external_id, j.location,
           js.fit_score, js.eligible_from_turkey
    FROM   jobs j
    LEFT JOIN job_scores js ON js.job_id = j.id
    WHERE  j.status = 'no_direct_apply'
      AND  j.source NOT IN (${sql.raw(aggSrcList)})
      AND  j.source != 'manual'
      AND  EXISTS (
             SELECT 1 FROM jobs j2
             WHERE  j2.company_name = j.company_name
               AND  j2.title        = j.title
               AND  j2.source NOT IN (${sql.raw(aggSrcList)})
               AND  j2.source       != 'manual'
               AND  j2.status       != 'no_direct_apply'
               AND  j2.id           != j.id
           )
  `) as unknown as {
    id: string; company_name: string; title: string; source: string
    external_id: string | null; location: string | null
    fit_score: number | null; eligible_from_turkey: string | null
  }[]

  console.log(`Found ${toRestore.length} wrongly demoted ATS row(s) to restore.\n`)

  if (toRestore.length === 0) {
    console.log('Nothing to restore.')
    await client.end(); process.exit(0)
  }

  // Show a sample
  console.log('Sample (first 20):')
  for (const r of toRestore.slice(0, 20)) {
    const elig  = r.eligible_from_turkey ?? 'unscored'
    const score = r.fit_score != null ? String(r.fit_score) : '?'
    console.log(`  [${r.source}] ${r.company_name} — "${r.title}" (${r.location ?? 'no loc'}) score=${score} elig=${elig}`)
  }
  if (toRestore.length > 20) console.log(`  ... and ${toRestore.length - 20} more`)

  // Restore in batches of 200
  const BATCH = 200
  let restored = 0
  for (let i = 0; i < toRestore.length; i += BATCH) {
    const batch = toRestore.slice(i, i + BATCH)
    const ids   = batch.map(r => `'${r.id}'`).join(', ')
    await db.execute(sql`
      UPDATE jobs
      SET    status = 'new'
      WHERE  id IN (${sql.raw(ids)})
    `)
    restored += batch.length
    process.stdout.write(`  Restored ${restored}/${toRestore.length}...\r`)
  }

  console.log(`\n\nRestored ${restored} row(s) to status='new'.`)

  // Report how many eligible (yes/likely) jobs came back
  const eligible = toRestore.filter(
    r => r.eligible_from_turkey === 'yes' || r.eligible_from_turkey === 'likely'
  )
  const eligible50 = eligible.filter(r => (r.fit_score ?? 0) >= 50)

  console.log(`\nEligible jobs restored:`)
  console.log(`  Total eligible (yes/likely): ${eligible.length}`)
  console.log(`  Score >= 50 (queue-eligible): ${eligible50.length}`)

  if (eligible50.length > 0) {
    console.log('\n  Queue-eligible restored (score ≥ 50):')
    const sorted = eligible50.sort((a, b) => (b.fit_score ?? 0) - (a.fit_score ?? 0))
    for (const r of sorted.slice(0, 30)) {
      console.log(`    ${String(r.fit_score).padStart(3)}  [${r.eligible_from_turkey}]  ${r.company_name} — "${r.title}"`)
    }
  }

  await client.end(); process.exit(0)
}

main().catch(e => { console.error(e); process.exit(1) })
