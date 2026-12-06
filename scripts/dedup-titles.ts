/**
 * Strip "CompanyName: " prefixes from aggregator job titles and merge TRUE duplicates.
 *
 * What is a TRUE duplicate:
 *   (a) An aggregator copy of an ATS job — same (company_name, normalized_title)
 *       where one row is aggregator-sourced and another is ATS-sourced.
 *       Keep the ATS row; mark all aggregator rows as no_direct_apply.
 *   (b) Multiple aggregator copies with no ATS row — same (company_name,
 *       normalized_title) across different aggregators.
 *       Keep the best one; mark the rest as no_direct_apply.
 *
 * What is NOT a duplicate:
 *   Two ATS postings with the same title but different external_ids (different
 *   locations / teams). The DB unique index already enforces (company, title,
 *   external_id) — different external_id = different posting, DO NOT touch.
 *
 * Run: railway run --service web -- npx tsx scripts/dedup-titles.ts
 *  OR: tsx --env-file=.env.local scripts/dedup-titles.ts  (needs public DATABASE_URL)
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../lib/db/schema'
import { eq, inArray, and, like, sql } from 'drizzle-orm'

const AGGREGATOR_SOURCES = ['wwr', 'remoteok', 'remotive', 'himalayas']

function getDbUrl(): string {
  const raw = process.env.DATABASE_URL ?? ''
  const pub = process.env.DATABASE_PUBLIC_URL ?? ''

  if (!raw.includes('railway.internal')) return raw || (pub || '')

  if (pub) return pub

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
    '  (b) railway run --service Postgres -- npx tsx scripts/dedup-titles.ts'
  )
  process.exit(1)
}

/** Same logic as normalizeJobTitle in ingest/route.ts */
function normalizeTitle(title: string): string {
  return title.replace(/^[^:]+:\s*/, '').trim()
}

function makeClient(dbUrl: string) {
  const client = postgres(dbUrl, { max: 1, ssl: 'require', connect_timeout: 30 })
  return { client, db: drizzle(client, { schema }) }
}

async function main() {
  const dbUrl = getDbUrl()
  console.log('=== Dedup Job Titles (v2) ===\n')

  // ── Phase 1: Strip aggregator-only prefixed titles ────────────────────────────
  // Only aggregator rows get stripped — ATS rows use "Role, Team: Specialization"
  // format legitimately.
  {
    const { client, db } = makeClient(dbUrl)
    const { jobs } = schema

    const candidates = await db
      .select({ id: jobs.id, company_name: jobs.company_name, title: jobs.title, source: jobs.source })
      .from(jobs)
      .where(and(
        inArray(jobs.source, AGGREGATOR_SOURCES),
        like(jobs.title, '%: %'),
      ))

    const prefixed = candidates.filter(j => {
      const norm = normalizeTitle(j.title)
      return norm !== j.title && norm.length > 0
    })

    console.log(`Found ${prefixed.length} aggregator row(s) with prefixed titles.`)

    let stripped = 0, demoted = 0, errors = 0
    for (const j of prefixed) {
      const newTitle = normalizeTitle(j.title)
      try {
        await db.update(jobs).set({ title: newTitle }).where(eq(jobs.id, j.id))
        console.log(`  STRIP  [${j.source}] ${j.company_name}: "${j.title}" → "${newTitle}"`)
        stripped++
      } catch (stripErr: unknown) {
        // Strip failed — check whether a row with the normalized title already exists for
        // this company. If yes: this is a true aggregator duplicate → demote it directly.
        // If no: log as unexpected error.
        const existing = await db
          .select({ id: jobs.id })
          .from(jobs)
          .where(and(eq(jobs.company_name, j.company_name), eq(jobs.title, newTitle)))
          .limit(1)
          .catch(() => [] as { id: string }[])

        if (existing.length > 0) {
          await db.update(jobs)
            .set({ status: 'no_direct_apply', direct_apply_url: null, direct_apply_source: null })
            .where(eq(jobs.id, j.id))
          console.log(`  DEDUP  [${j.source}] ${j.company_name}: "${j.title}" (normalized title exists — demoted)`)
          demoted++
        } else {
          const msg = stripErr instanceof Error ? stripErr.message : String(stripErr)
          console.error(`  ERROR  ${j.company_name} "${j.title}": ${msg}`)
          errors++
        }
      }
    }
    console.log(`\nPhase 1: ${stripped} stripped, ${demoted} demoted, ${errors} errors.\n`)
    await client.end()
  }

  // ── Phase 2: Merge true duplicates ───────────────────────────────────────────
  // A true duplicate group: same (company_name, title) where at least one row
  // is aggregator-sourced. ATS-only groups are left alone.

  const aggSrcList = AGGREGATOR_SOURCES.map(s => `'${s}'`).join(', ')

  let offset = 0
  const PAGE = 100
  let totalMerged = 0
  let batchNum = 0

  console.log('Phase 2: Merging true duplicates (aggregator vs ATS, or agg vs agg)...\n')

  while (true) {
    // Reconnect each batch to avoid ECONNRESET on long runs
    const { client, db } = makeClient(dbUrl)
    const { jobs } = schema

    const groups = await db.execute(sql`
      SELECT   company_name, title, count(*) AS cnt,
               bool_or(source IN (${sql.raw(aggSrcList)})) AS has_aggregator,
               bool_or(source NOT IN (${sql.raw(aggSrcList)}) AND source != 'manual') AS has_ats
      FROM     jobs
      GROUP BY company_name, title
      HAVING   count(*) > 1
        AND    bool_or(source IN (${sql.raw(aggSrcList)}))   -- only groups with at least one aggregator row
      ORDER BY company_name, title
      LIMIT    ${PAGE} OFFSET ${offset}
    `) as unknown as {
      company_name: string; title: string; cnt: number
      has_aggregator: boolean; has_ats: boolean
    }[]

    if (groups.length === 0) break
    batchNum++

    let batchMerged = 0

    for (const group of groups) {
      const rows = await db
        .select({
          id:               jobs.id,
          source:           jobs.source,
          status:           jobs.status,
          external_id:      jobs.external_id,
          direct_apply_url: jobs.direct_apply_url,
          first_seen_at:    jobs.first_seen_at,
        })
        .from(jobs)
        .where(and(
          eq(jobs.company_name, group.company_name),
          eq(jobs.title, group.title),
        ))
        .orderBy(jobs.first_seen_at)

      const atsRows  = rows.filter(r => !AGGREGATOR_SOURCES.includes(r.source) && r.source !== 'manual')
      const aggRows  = rows.filter(r => AGGREGATOR_SOURCES.includes(r.source))

      if (group.has_ats) {
        // Case (a): ATS + aggregator — demote all aggregator rows. Keep all ATS rows.
        const toMark = aggRows.filter(r => r.status !== 'no_direct_apply')
        if (toMark.length === 0) continue

        const ids = toMark.map(r => r.id)
        await db.update(jobs)
          .set({ status: 'no_direct_apply', direct_apply_url: null, direct_apply_source: null })
          .where(inArray(jobs.id, ids))

        console.log(`  (a) ${group.company_name} — "${group.title}" (×${group.cnt}): demoted ${toMark.length} aggregator rows`)
        batchMerged += toMark.length
      } else {
        // Case (b): aggregator-only — keep the best one, demote the rest.
        const withUrl  = aggRows.filter(r => r.direct_apply_url)
        const winner   = (withUrl.length > 0 ? withUrl : aggRows).at(-1)!
        const losers   = aggRows.filter(r => r.id !== winner.id && r.status !== 'no_direct_apply')
        if (losers.length === 0) continue

        const ids = losers.map(r => r.id)
        await db.update(jobs)
          .set({ status: 'no_direct_apply', direct_apply_url: null, direct_apply_source: null })
          .where(inArray(jobs.id, ids))

        console.log(`  (b) ${group.company_name} — "${group.title}" (×${group.cnt}): kept 1 aggregator, demoted ${losers.length}`)
        batchMerged += losers.length
      }
    }

    totalMerged += batchMerged
    console.log(`\n  Batch ${batchNum} (offset ${offset}): merged ${batchMerged}. Total so far: ${totalMerged}\n`)
    offset += PAGE
    await client.end()
  }

  console.log(`\nPhase 2 complete. Total merged (set to no_direct_apply): ${totalMerged}`)
  process.exit(0)
}

main().catch(e => { console.error(e); process.exit(1) })
