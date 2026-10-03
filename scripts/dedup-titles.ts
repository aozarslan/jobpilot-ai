/**
 * One-off: strip "CompanyName: " prefixes from job titles and merge duplicate rows.
 *
 * Problem: some aggregator sources (WWR, Himalayas) prefix titles with the company name,
 * e.g. "Platform.sh: Billing Systems Architect". The ingest normalizer strips these for
 * NEW jobs but existing rows were never patched. This creates duplicates when the same
 * job comes in again normalized.
 *
 * Fix:
 *  1. Strip prefixes from all existing rows where title starts with "Text: ".
 *  2. Find resulting groups of (company_name, normalized_title) with multiple rows.
 *  3. Keep the "best" row per group (ATS source beats aggregator; then newest).
 *     Aggregator duplicates are set to status='no_direct_apply' (not deleted).
 *
 * Run: tsx --env-file=.env.local scripts/dedup-titles.ts
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../lib/db/schema'
import { eq, inArray, and, like, sql } from 'drizzle-orm'

const AGGREGATOR_SOURCES = ['wwr', 'remoteok', 'remotive', 'himalayas']

const rawUrl = process.env.DATABASE_URL ?? ''
const dbUrl = rawUrl
  .replace('postgres.railway.internal:5432', 'tokaido.proxy.rlwy.net:34299')
  .replace('@postgres.railway.internal', '@tokaido.proxy.rlwy.net:34299')
const client = postgres(dbUrl, { max: 1, ssl: !dbUrl.includes('railway.internal') ? 'require' : false })
const db = drizzle(client, { schema })
const { jobs } = schema

/** Same logic as normalizeJobTitle in ingest/route.ts */
function normalizeTitle(title: string): string {
  return title.replace(/^[^:]+:\s*/, '').trim()
}

async function main() {
  console.log('=== Dedup Job Titles ===\n')

  // ── 1. Find rows with prefixed titles ────────────────────────────────────────
  // A prefix looks like "Something: " — the text before the first colon is removed.
  const candidates = await db
    .select({ id: jobs.id, company_name: jobs.company_name, title: jobs.title, status: jobs.status, source: jobs.source })
    .from(jobs)
    .where(like(jobs.title, '%: %'))

  const prefixed = candidates.filter(j => {
    const norm = normalizeTitle(j.title)
    return norm !== j.title && norm.length > 0
  })

  console.log(`Found ${prefixed.length} row(s) with prefixed titles.`)

  if (prefixed.length === 0) {
    console.log('Nothing to do.')
    await client.end()
    process.exit(0)
  }

  // ── 2. Update titles in place ────────────────────────────────────────────────
  let updated = 0
  for (const j of prefixed) {
    const newTitle = normalizeTitle(j.title)
    try {
      await db.update(jobs)
        .set({ title: newTitle })
        .where(eq(jobs.id, j.id))
      console.log(`  STRIP  [${j.source}] ${j.company_name}: "${j.title}" → "${newTitle}"`)
      updated++
    } catch (e: unknown) {
      // Unique constraint violation: a row with the normalized title already exists.
      const msg = e instanceof Error ? e.message : String(e)
      if (msg.includes('unique') || msg.includes('duplicate') || msg.includes('23505')) {
        console.log(`  SKIP   [${j.source}] ${j.company_name}: "${j.title}" (conflict with existing normalized row — will dedup below)`)
      } else {
        console.error(`  ERROR  ${j.company_name} "${j.title}": ${msg}`)
      }
    }
  }
  console.log(`\nUpdated ${updated} titles.\n`)

  // ── 3. Find remaining duplicates by (company_name, title) ───────────────────
  const dupeGroups = await db.execute(sql`
    SELECT company_name, title, count(*) AS cnt
    FROM jobs
    GROUP BY company_name, title
    HAVING count(*) > 1
    ORDER BY cnt DESC, company_name, title
  `) as unknown as { company_name: string; title: string; cnt: number }[]

  if (dupeGroups.length === 0) {
    console.log('No duplicate (company_name, title) groups found after normalization.')
    await client.end()
    process.exit(0)
  }

  console.log(`Found ${dupeGroups.length} duplicate group(s):\n`)
  let merged = 0

  for (const group of dupeGroups) {
    const rows = await db
      .select({
        id:               jobs.id,
        title:            jobs.title,
        source:           jobs.source,
        status:           jobs.status,
        direct_apply_url: jobs.direct_apply_url,
        first_seen_at:    jobs.first_seen_at,
      })
      .from(jobs)
      .where(and(
        eq(jobs.company_name, group.company_name),
        eq(jobs.title, group.title),
      ))
      .orderBy(jobs.first_seen_at)

    // Pick the "best" row to keep:
    //   1. Prefer ATS-sourced rows (not aggregator, not manual)
    //   2. Among ties, prefer the one with a direct_apply_url
    //   3. Among ties, prefer newest (last in ordered list)
    const atsRows  = rows.filter(r => !AGGREGATOR_SOURCES.includes(r.source) && r.source !== 'manual')
    const pool     = atsRows.length > 0 ? atsRows : rows
    const withUrl  = pool.filter(r => r.direct_apply_url)
    const winner   = (withUrl.length > 0 ? withUrl : pool).at(-1)!

    const losers = rows.filter(r => r.id !== winner.id)

    console.log(`  ${group.company_name} — "${group.title}" (×${group.cnt})`)
    console.log(`    KEEP [${winner.source}] status=${winner.status} url=${winner.direct_apply_url ?? '(none)'}`)

    for (const loser of losers) {
      console.log(`    DROP [${loser.source}] status=${loser.status} → no_direct_apply`)
      await db.update(jobs)
        .set({ status: 'no_direct_apply', direct_apply_url: null, direct_apply_source: null })
        .where(eq(jobs.id, loser.id))
      merged++
    }
    console.log()
  }

  console.log(`Deduped ${merged} duplicate row(s) (set to no_direct_apply).`)
  await client.end()
  process.exit(0)
}

main().catch(e => { console.error(e); process.exit(1) })
