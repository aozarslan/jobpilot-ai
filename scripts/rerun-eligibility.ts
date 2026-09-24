/**
 * rerun-eligibility.ts — re-check all queued jobs for:
 *  1. Geographic restriction signals in title or description (hasGeoRestriction)
 *  2. Re-classify remote_eligible from location (classifyRemoteEligibility)
 *
 * Jobs that fail are moved to status='skipped' with remote_eligible=false.
 * Run: railway run --service web npx tsx scripts/rerun-eligibility.ts
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../lib/db/schema'
import { eq, sql, inArray, and } from 'drizzle-orm'
import { hasGeoRestriction, classifyRemoteEligibility } from '../lib/jobs/classify'

const rawUrl = process.env.DATABASE_URL ?? ''
const publicUrl = rawUrl
  .replace('postgres.railway.internal:5432', 'tokaido.proxy.rlwy.net:34299')
  .replace('@postgres.railway.internal', '@tokaido.proxy.rlwy.net:34299')
const client = postgres(publicUrl, { max: 1, ssl: 'require' })
const db = drizzle(client, { schema })
const { jobs, applications } = schema

async function main() {
  // Load all queued jobs with description + location
  const queued = await db
    .select({
      id:             jobs.id,
      title:          jobs.title,
      company_name:   jobs.company_name,
      location:       jobs.location,
      source:         jobs.source,
      description:    jobs.description,
      remote_eligible: jobs.remote_eligible,
    })
    .from(jobs)
    .where(eq(jobs.status, 'queued'))

  console.log(`\nChecking ${queued.length} queued jobs for geo restrictions...\n`)

  const toSkip: string[] = []
  const toFixEligible: { id: string; val: boolean | null }[] = []

  for (const j of queued) {
    const desc = j.description ?? ''

    // 1. Geo restriction in title/description
    if (hasGeoRestriction(j.title, desc)) {
      console.log(`  GEO RESTRICTED: ${j.company_name.padEnd(30)} ${j.title}`)
      toSkip.push(j.id)
      continue
    }

    // 2. Re-classify remote_eligible from location
    const reClassified = classifyRemoteEligibility(j.location, j.source)
    if (reClassified === false && j.remote_eligible !== false) {
      console.log(`  INELIGIBLE LOCATION: ${j.company_name.padEnd(30)} loc="${j.location}"`)
      toSkip.push(j.id)
    } else if (reClassified !== j.remote_eligible) {
      toFixEligible.push({ id: j.id, val: reClassified })
    }
  }

  // Apply skips + auto-archive any unsent drafts for newly-ineligible jobs
  if (toSkip.length > 0) {
    await db.update(jobs)
      .set({ status: 'skipped', remote_eligible: false })
      .where(inArray(jobs.id, toSkip))
    const archived = await db.update(applications)
      .set({ status: 'archived' })
      .where(and(
        inArray(applications.job_id, toSkip),
        inArray(applications.status as any, ['draft', 'review_manually']),
      ))
      .returning({ id: applications.id })
    console.log(`\nSkipped ${toSkip.length} geo/location-restricted jobs, archived ${archived.length} draft(s)`)
  } else {
    console.log('\nNo geo-restricted jobs found in queue')
  }

  // Fix mis-classified eligibility (don't skip, just correct the flag)
  let fixCount = 0
  for (const { id, val } of toFixEligible) {
    await db.update(jobs).set({ remote_eligible: val }).where(eq(jobs.id, id))
    fixCount++
  }
  if (fixCount > 0) console.log(`\nFixed remote_eligible flag on ${fixCount} jobs`)

  // Final queue count
  const [[{ qc }]] = await Promise.all([
    db.select({ qc: sql<number>`count(*)::int` }).from(jobs).where(eq(jobs.status, 'queued')),
  ])
  console.log(`\nQueued jobs remaining: ${qc}`)

  await client.end()
  process.exit(0)
}

main().catch(e => { console.error(e); process.exit(1) })
