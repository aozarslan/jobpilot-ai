/**
 * reclassify-backfill.ts
 *
 * 1. Backfill company_id on all jobs (match by normalised company name).
 * 2. Re-run classifyRemoteEligibility on ALL jobs in batches of 100.
 * 3. Report stats: remote_eligible counts, passesPreFilter count, Turkish-company jobs.
 */

import { db } from '../lib/db/index'
import { jobs, companies } from '../lib/db/schema'
import { classifyRemoteEligibility, passesPreFilter } from '../lib/jobs/classify'
import { eq, isNull, sql } from 'drizzle-orm'

// ---------- helpers ----------

function normalize(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '') // strip punctuation / spaces
}

// ---------- step 1: backfill company_id ----------

async function backfillCompanyId() {
  console.log('\n=== STEP 1: Backfill company_id ===')

  // Load all companies into a map: normalizedName → id
  const allCompanies = await db.select({ id: companies.id, name: companies.name }).from(companies)
  const companyMap = new Map<string, string>()
  for (const c of allCompanies) {
    companyMap.set(normalize(c.name), c.id)
  }
  console.log(`Loaded ${allCompanies.length} companies from DB.`)

  // Load jobs that have no company_id
  const noIdJobs = await db
    .select({ id: jobs.id, company_name: jobs.company_name })
    .from(jobs)
    .where(isNull(jobs.company_id))

  console.log(`Jobs missing company_id: ${noIdJobs.length}`)

  let matched = 0
  let unmatched = 0
  const unmatchedNames = new Map<string, number>() // name → frequency

  // Group matches: companyId → list of job ids
  const matchGroups = new Map<string, string[]>()

  for (const job of noIdJobs) {
    const key = normalize(job.company_name)
    const cid = companyMap.get(key)
    if (cid) {
      if (!matchGroups.has(cid)) matchGroups.set(cid, [])
      matchGroups.get(cid)!.push(job.id)
      matched++
    } else {
      unmatched++
      unmatchedNames.set(job.company_name, (unmatchedNames.get(job.company_name) ?? 0) + 1)
    }
  }

  // Bulk update per company group
  for (const [cid, ids] of matchGroups) {
    const idList = ids.map((id) => `'${id}'::uuid`).join(', ')
    await db.execute(sql.raw(
      `UPDATE jobs SET company_id = '${cid}'::uuid WHERE id IN (${idList})`
    ))
  }

  console.log(`  Matched:   ${matched}`)
  console.log(`  Unmatched: ${unmatched}`)

  // Top 20 unmatched by frequency
  const sorted = [...unmatchedNames.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)
  if (sorted.length > 0) {
    console.log('\n  Top 20 unmatched company names:')
    sorted.forEach(([name, count], i) => {
      console.log(`    ${i + 1}. "${name}" (${count} job${count > 1 ? 's' : ''})`)
    })
  } else {
    console.log('  No unmatched companies.')
  }
}

// ---------- step 2: reclassify remote_eligible ----------

async function reclassifyAll() {
  console.log('\n=== STEP 2: Reclassify remote_eligible (batch 100) ===')

  // Count total
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(jobs)
  console.log(`Total jobs: ${total}`)

  const BATCH = 100
  let offset = 0
  let processed = 0

  while (offset < total) {
    const batch = await db
      .select({ id: jobs.id, location: jobs.location, source: jobs.source })
      .from(jobs)
      .limit(BATCH)
      .offset(offset)

    if (batch.length === 0) break

    // Build a single bulk UPDATE using a VALUES list:
    //   UPDATE jobs SET remote_eligible = v.eligible
    //   FROM (VALUES (...), ...) AS v(id, eligible)
    //   WHERE jobs.id = v.id::uuid
    const valueRows = batch.map((job) => {
      const eligible = classifyRemoteEligibility(job.location, job.source)
      // eligible is boolean | null — cast to text then to boolean for the VALUES list
      const val = eligible === null ? 'NULL' : eligible ? 'TRUE' : 'FALSE'
      return `('${job.id}'::uuid, ${val}::boolean)`
    })

    await db.execute(sql.raw(
      `UPDATE jobs SET remote_eligible = v.eligible
       FROM (VALUES ${valueRows.join(', ')}) AS v(id, eligible)
       WHERE jobs.id = v.id`
    ))

    processed += batch.length
    offset += BATCH

    if (processed % 500 === 0 || processed >= total) {
      console.log(`  Processed ${processed} / ${total}`)
    }
  }

  console.log(`Done. ${processed} jobs reclassified.`)
}

// ---------- step 3: stats ----------

async function reportStats() {
  console.log('\n=== STEP 3: Stats ===')

  // remote_eligible counts
  const [trueCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(jobs)
    .where(eq(jobs.remote_eligible, true))

  const [falseCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(jobs)
    .where(eq(jobs.remote_eligible, false))

  const [nullCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(jobs)
    .where(isNull(jobs.remote_eligible))

  console.log(`remote_eligible=true:  ${trueCount.n}`)
  console.log(`remote_eligible=false: ${falseCount.n}`)
  console.log(`remote_eligible=null:  ${nullCount.n}`)

  // passesPreFilter count — must load all jobs (title, remote_eligible, posted_at)
  const allJobs = await db
    .select({
      title: jobs.title,
      remote_eligible: jobs.remote_eligible,
      posted_at: jobs.posted_at,
    })
    .from(jobs)

  const preFilterPassed = allJobs.filter((j) =>
    passesPreFilter({
      title: j.title,
      remote_eligible: j.remote_eligible ?? null,
      posted_at: j.posted_at ?? null,
    })
  ).length

  console.log(`\npassesPreFilter(): ${preFilterPassed} jobs`)

  // Jobs belonging to Turkish companies
  const [turkishCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(jobs)
    .innerJoin(companies, eq(jobs.company_id, companies.id))
    .where(eq(companies.is_turkish, true))

  console.log(`Turkish-company jobs (is_turkish=true): ${turkishCount.n}`)
}

// ---------- main ----------

async function main() {
  try {
    await backfillCompanyId()
    await reclassifyAll()
    await reportStats()
    console.log('\nDone.')
    process.exit(0)
  } catch (err) {
    console.error('Fatal error:', err)
    process.exit(1)
  }
}

main()
