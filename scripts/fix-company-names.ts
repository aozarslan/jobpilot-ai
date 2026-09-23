import { db } from '../lib/db/index'
import { jobs, companies } from '../lib/db/schema'
import { sql, isNull, inArray, eq, ilike, and, or, not } from 'drizzle-orm'

const SOURCES = ['wwr', 'remotive', 'remoteok', 'himalayas'] as const

const JOB_TITLE_KEYWORDS = [
  'Engineer', 'Developer', 'Architect', 'Manager', 'Analyst', 'Specialist',
  'Designer', 'Director', 'Lead', 'Head', 'Consultant', 'Coordinator',
  'Administrator', 'Officer', 'Programmer', 'Scientist', 'Researcher',
]

function looksGarbled(companyName: string): boolean {
  const afterColon = companyName.includes(': ')
    ? companyName.slice(companyName.indexOf(': ') + 2)
    : null
  if (!afterColon) return false
  if (afterColon.length > 20) return true
  return JOB_TITLE_KEYWORDS.some(kw =>
    afterColon.toLowerCase().includes(kw.toLowerCase())
  )
}

function extractCompanyFromGarbled(companyName: string): string | null {
  if (!companyName.includes(': ')) return null
  const colonIdx = companyName.indexOf(': ')
  const afterColon = companyName.slice(colonIdx + 2)
  if (afterColon.length > 20 || JOB_TITLE_KEYWORDS.some(kw => afterColon.toLowerCase().includes(kw.toLowerCase()))) {
    return companyName.slice(0, colonIdx).trim()
  }
  return null
}

async function main() {
  console.log('=== Part 2: Fix garbled company_names ===\n')

  // Query jobs where company_name LIKE '%: %' and source in aggregate sources
  const garbledJobs = await db
    .select({ id: jobs.id, company_name: jobs.company_name, title: jobs.title })
    .from(jobs)
    .where(
      and(
        ilike(jobs.company_name, '%: %'),
        inArray(jobs.source, SOURCES as unknown as string[])
      )
    )

  console.log(`Found ${garbledJobs.length} jobs with '%: %' in company_name`)

  let fixedCount = 0
  const examples: Array<{ old: string; new: string }> = []

  for (const job of garbledJobs) {
    const extracted = extractCompanyFromGarbled(job.company_name)
    if (extracted && extracted.length > 0) {
      await db
        .update(jobs)
        .set({ company_name: extracted })
        .where(eq(jobs.id, job.id))
      if (examples.length < 5) {
        examples.push({ old: job.company_name, new: extracted })
      }
      fixedCount++
    }
  }

  console.log(`Fixed ${fixedCount} rows.\n`)
  if (examples.length > 0) {
    console.log('Examples:')
    for (const ex of examples) {
      console.log(`  "${ex.old}" → "${ex.new}"`)
    }
  }

  console.log('\n=== Part 3: Create company records for unmatched jobs ===\n')

  // Get all jobs with no company_id from aggregate sources
  const unmatchedJobs = await db
    .select({ company_name: jobs.company_name })
    .from(jobs)
    .where(
      and(
        isNull(jobs.company_id),
        inArray(jobs.source, SOURCES as unknown as string[])
      )
    )

  // Deduplicate and filter out garbled names
  const uniqueNames = [...new Set(unmatchedJobs.map(j => j.company_name))]
  const validNames = uniqueNames.filter(name => !looksGarbled(name) && name !== 'Unknown' && name.trim().length > 0)

  console.log(`Unmatched jobs: ${unmatchedJobs.length}`)
  console.log(`Unique company names: ${uniqueNames.length}`)
  console.log(`Valid (non-garbled) names: ${validNames.length}\n`)

  // Get existing company names to avoid unnecessary work
  const existingCompanies = await db
    .select({ name: companies.name })
    .from(companies)

  const existingNamesLower = new Set(existingCompanies.map(c => c.name.toLowerCase().trim()))

  const toInsert = validNames.filter(name => !existingNamesLower.has(name.toLowerCase().trim()))

  console.log(`New companies to insert: ${toInsert.length}`)

  let insertedCount = 0
  if (toInsert.length > 0) {
    // Insert in batches of 50
    const batchSize = 50
    for (let i = 0; i < toInsert.length; i += batchSize) {
      const batch = toInsert.slice(i, i + batchSize)
      const result = await db
        .insert(companies)
        .values(
          batch.map(name => ({
            name,
            domain: null,
            careers_url: null,
            ats_type: 'manual',
            ats_board_token: null,
            country: null,
            is_turkish: false,
            is_active: true,
            notes: 'Auto-created from aggregate source',
          }))
        )
        .onConflictDoNothing()
      insertedCount += batch.length
    }
    console.log(`Inserted ${insertedCount} company records (onConflictDoNothing applied)\n`)
  }

  // Backfill company_id on jobs
  console.log('Backfilling company_id on jobs...')

  // Re-fetch all companies (now including newly inserted)
  const allCompanies = await db
    .select({ id: companies.id, name: companies.name })
    .from(companies)

  const companyByName = new Map(allCompanies.map(c => [c.name.toLowerCase().trim(), c.id]))

  // Fetch all unmatched jobs again (after fixes, some company_names may have changed)
  const stillUnmatched = await db
    .select({ id: jobs.id, company_name: jobs.company_name })
    .from(jobs)
    .where(
      and(
        isNull(jobs.company_id),
        inArray(jobs.source, SOURCES as unknown as string[])
      )
    )

  let backfilledCount = 0
  for (const job of stillUnmatched) {
    const companyId = companyByName.get(job.company_name.toLowerCase().trim())
    if (companyId) {
      await db
        .update(jobs)
        .set({ company_id: companyId })
        .where(eq(jobs.id, job.id))
      backfilledCount++
    }
  }

  console.log(`Backfilled company_id on ${backfilledCount} jobs\n`)

  // Final count of remaining unmatched
  const remainingUnmatched = await db
    .select({ count: sql<number>`count(*)` })
    .from(jobs)
    .where(
      and(
        isNull(jobs.company_id),
        inArray(jobs.source, SOURCES as unknown as string[])
      )
    )

  const remaining = Number(remainingUnmatched[0]?.count ?? 0)

  console.log('=== Summary ===')
  console.log(`  Company names fixed (garbled): ${fixedCount}`)
  console.log(`  Company records created:       ${insertedCount}`)
  console.log(`  Jobs newly matched:            ${backfilledCount}`)
  console.log(`  Remaining unmatched jobs:      ${remaining}`)
}

main().catch(err => {
  console.error('Script failed:', err)
  process.exit(1)
})
