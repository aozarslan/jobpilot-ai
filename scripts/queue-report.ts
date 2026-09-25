import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { jobs, job_scores, companies } from '../lib/db/schema'
import { eq, sql, and } from 'drizzle-orm'

async function main() {
  const client = postgres(process.env.DATABASE_URL!)
  const db = drizzle(client)

  const top = await db
    .select({
      title: jobs.title,
      company: jobs.company_name,
      source: jobs.source,
      score: job_scores.fit_score,
      seniority: job_scores.seniority_match,
      eligible: job_scores.eligible_from_turkey,
      apply_url: jobs.apply_url,
      direct_url: jobs.direct_apply_url,
    })
    .from(jobs)
    .leftJoin(job_scores, eq(job_scores.job_id, jobs.id))
    .where(eq(jobs.status, 'queued'))
    .orderBy(sql`${job_scores.fit_score} DESC NULLS LAST`)
    .limit(15)

  console.log('\n=== TOP 15 QUEUED JOBS ===')
  for (const j of top) {
    const applyStr = j.direct_url ?? j.apply_url ?? '—'
    console.log(`[${j.score ?? '?'}] ${j.company} — ${j.title}`)
    console.log(`  src:${j.source} seniority:${j.seniority} eligible:${j.eligible}`)
    console.log(`  apply: ${applyStr.slice(0, 90)}`)
  }

  const counts = await db
    .select({ status: jobs.status, cnt: sql<number>`count(*)` })
    .from(jobs).groupBy(jobs.status)
  console.log('\n=== JOB STATUS COUNTS ===')
  for (const r of counts) console.log(`  ${r.status}: ${r.cnt}`)

  const aggNoUrl = await db
    .select({ cnt: sql<number>`count(*)` })
    .from(jobs)
    .where(and(
      eq(jobs.status, 'queued'),
      sql`${jobs.source} IN ('wwr','remoteok','remotive','himalayas')`,
      sql`${jobs.direct_apply_url} IS NULL`
    ))
  console.log('\n=== AGGREGATOR JOBS IN QUEUE WITH NO DIRECT URL (should be 0) ===')
  console.log(`  Count: ${aggNoUrl[0]?.cnt ?? '?'}`)

  const sm = await db
    .select({ title: jobs.title, score: job_scores.fit_score, seniority: job_scores.seniority_match, status: jobs.status })
    .from(jobs)
    .leftJoin(job_scores, eq(job_scores.job_id, jobs.id))
    .where(sql`lower(${jobs.company_name}) like '%sticker mule%'`)
  console.log('\n=== STICKER MULE JOBS ===')
  for (const r of sm) console.log(`  [${r.score ?? '?'}/seniority:${r.seniority}] ${r.title} (${r.status})`)

  const newCos = await db
    .select({ name: companies.name, ats_type: companies.ats_type, ats_board_token: companies.ats_board_token })
    .from(companies)
    .where(sql`${companies.created_at} > NOW() - INTERVAL '14 days'`)
    .orderBy(companies.created_at)
  console.log('\n=== COMPANIES ADDED IN LAST 14 DAYS ===')
  for (const c of newCos) console.log(`  ${c.name} (${c.ats_type}/${c.ats_board_token})`)
  console.log(`  Total: ${newCos.length}`)

  await client.end()
}
main().catch(e => { console.error(e); process.exit(1) })
