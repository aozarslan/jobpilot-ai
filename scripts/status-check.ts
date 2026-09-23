/**
 * Status check — read-only, no side effects
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { applications, companies, cv_versions, job_scores, jobs, logs } from '../lib/db/schema'
import { eq, desc, sql } from 'drizzle-orm'
import { passesPreFilter } from '../lib/jobs/classify'

const client = postgres(process.env.DATABASE_URL!, { max: 1 })
const db = drizzle(client)

async function main() {
  // 1. Test email / replied status
  console.log('\n=== 1. Applications status ===')
  const apps = await db
    .select({
      id: applications.id,
      status: applications.status,
      gmail_thread_id: applications.gmail_thread_id,
      sent_at: applications.sent_at,
      last_reply_at: applications.last_reply_at,
      follow_up_drafted: applications.follow_up_drafted,
    })
    .from(applications)
    .orderBy(desc(applications.created_at))
    .limit(10)
  console.log(`Total shown: ${apps.length}`)
  for (const a of apps) {
    console.log(`  ${a.status} | thread:${a.gmail_thread_id ?? 'none'} | sent:${a.sent_at ?? 'no'} | reply:${a.last_reply_at ?? 'no'}`)
  }

  // 2. Job stats
  console.log('\n=== 2. Job pipeline stats ===')
  const jobStats = await db
    .select({ status: jobs.status, count: sql<number>`count(*)::int` })
    .from(jobs)
    .groupBy(jobs.status)
  for (const s of jobStats) console.log(`  ${s.status}: ${s.count}`)

  // 3. Scoring stats
  console.log('\n=== 3. Scoring ===')
  const [scoreCount] = await db.select({ n: sql<number>`count(*)::int` }).from(job_scores)
  console.log(`  Total scores: ${scoreCount.n}`)
  const [tokenSum] = await db
    .select({ total: sql<number>`coalesce(sum(tokens_used),0)::int` })
    .from(logs)
    .where(eq(logs.event_type, 'score'))
  console.log(`  Total tokens (score logs): ${tokenSum.total}`)
  // Haiku pricing: $1/M input, $5/M output. Assume 85/15 split.
  const approxCost = (tokenSum.total * 0.85 * (1/1e6) + tokenSum.total * 0.15 * (5/1e6)).toFixed(4)
  console.log(`  Approx cost: ~$${approxCost}`)

  // 4. Remote eligible + pre-filter
  console.log('\n=== 4. Remote/pre-filter stats ===')
  const [remYes] = await db.select({ n: sql<number>`count(*)::int` }).from(jobs).where(eq(jobs.remote_eligible, true))
  const [remNo]  = await db.select({ n: sql<number>`count(*)::int` }).from(jobs).where(eq(jobs.remote_eligible, false))
  const [remNull]= await db.select({ n: sql<number>`count(*)::int` }).from(jobs).where(sql`remote_eligible IS NULL`)
  console.log(`  remote=yes: ${remYes.n}  no: ${remNo.n}  null: ${remNull.n}`)

  const allForFilter = await db
    .select({ title: jobs.title, remote_eligible: jobs.remote_eligible, posted_at: jobs.posted_at })
    .from(jobs)
  const passing = allForFilter.filter(j => passesPreFilter({ title: j.title, remote_eligible: j.remote_eligible ?? null, posted_at: j.posted_at ?? null }))
  console.log(`  passesPreFilter: ${passing.length}`)

  // 5. Turkish-company jobs
  console.log('\n=== 5. Turkish-company jobs ===')
  const turkishJobs = await db
    .select({ title: jobs.title, company_name: jobs.company_name, location: jobs.location, remote_eligible: jobs.remote_eligible, posted_at: jobs.posted_at })
    .from(jobs)
    .innerJoin(companies, eq(jobs.company_id, companies.id))
    .where(eq(companies.is_turkish, true))
    .limit(200)
  console.log(`  Total Turkish-company jobs: ${turkishJobs.length}`)
  const turkPassing = turkishJobs.filter(j => passesPreFilter({ title: j.title, remote_eligible: j.remote_eligible ?? null, posted_at: j.posted_at ?? null }))
  console.log(`  Passing pre-filter: ${turkPassing.length}`)
  console.log('  First 10 passing:')
  turkPassing.slice(0, 10).forEach((j, i) => {
    console.log(`    ${i+1}. "${j.title}" @ ${j.company_name} | ${j.location ?? 'no loc'} | re=${j.remote_eligible}`)
  })

  // 6. CV versions in DB
  console.log('\n=== 6. CV versions in DB ===')
  const cvRows = await db
    .select({ variant: cv_versions.variant, version: cv_versions.version, approved: cv_versions.approved, filename: cv_versions.filename, created_at: cv_versions.created_at })
    .from(cv_versions)
    .orderBy(desc(cv_versions.created_at))
  for (const c of cvRows) {
    console.log(`  ${c.variant} v${c.version} | approved:${c.approved} | ${c.filename} | ${c.created_at?.toISOString()}`)
  }

  // 7. Recent logs
  console.log('\n=== 7. Recent logs (last 5) ===')
  const recentLogs = await db
    .select({ event_type: logs.event_type, status: logs.status, message: logs.message, created_at: logs.created_at, tokens_used: logs.tokens_used })
    .from(logs)
    .orderBy(desc(logs.created_at))
    .limit(5)
  for (const l of recentLogs) {
    console.log(`  [${l.status}] ${l.event_type} | ${l.message?.slice(0, 80)} | tokens:${l.tokens_used} | ${l.created_at?.toISOString()}`)
  }

  // 8. Company stats
  console.log('\n=== 8. Companies ===')
  const [total] = await db.select({ n: sql<number>`count(*)::int` }).from(companies)
  const [active] = await db.select({ n: sql<number>`count(*)::int` }).from(companies).where(eq(companies.is_active, true))
  const [turkish] = await db.select({ n: sql<number>`count(*)::int` }).from(companies).where(eq(companies.is_turkish, true))
  console.log(`  Total: ${total.n}  Active: ${active.n}  Turkish: ${turkish.n}`)

  // 9. Jobs with company_id null (unmatched)
  const [noId] = await db.select({ n: sql<number>`count(*)::int` }).from(jobs).where(sql`company_id IS NULL`)
  console.log(`  Jobs with no company_id: ${noId.n}`)

  await client.end()
}

main().catch(err => { console.error(err); process.exit(1) })
