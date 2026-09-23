/**
 * report-data.ts — collect all data for session report
 * Run: railway run --service web npx tsx scripts/report-data.ts
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../lib/db/schema'
import { eq, desc, sql, and, isNotNull, ilike } from 'drizzle-orm'
import { passesPreFilter } from '../lib/jobs/classify'

// Patch internal hostname → public TCP proxy BEFORE any connection
const rawUrl = process.env.DATABASE_URL ?? ''
const publicUrl = rawUrl
  .replace('postgres.railway.internal:5432', 'tokaido.proxy.rlwy.net:34299')
  .replace('@postgres.railway.internal', '@tokaido.proxy.rlwy.net:34299')

// Create a fresh client pointing to the public endpoint
const client = postgres(publicUrl, { max: 1, ssl: 'require' })
const db = drizzle(client, { schema })

const { jobs, companies, applications, job_scores } = schema

async function main() {
  // ── (a) Canary stats ─────────────────────────────────────────────────────────
  const [[{ ct }], [{ cf }], [{ cn }]] = await Promise.all([
    db.select({ ct: sql<number>`count(*)::int` }).from(jobs).where(eq(jobs.ai_canary, true)),
    db.select({ cf: sql<number>`count(*)::int` }).from(jobs).where(eq(jobs.ai_canary, false)),
    db.select({ cn: sql<number>`count(*)::int` }).from(jobs).where(sql`${jobs.ai_canary} IS NULL`),
  ])
  console.log('\n══ (a) CANARY SCAN ══')
  console.log(`  true=${ct}  false=${cf}  null=${cn}`)

  const alJobs = await db
    .select({ id: jobs.id, title: jobs.title, ai_canary: jobs.ai_canary, canary_snippet: jobs.canary_snippet, status: jobs.status })
    .from(jobs).where(sql`lower(${jobs.company_name}) like '%airspace%'`)
  const alDrafts = alJobs.length > 0
    ? await db.select({ id: applications.id, status: applications.status })
        .from(applications).where(eq(applications.job_id, alJobs[0].id))
    : []
  console.log('\n  Airspace Link:')
  for (const j of alJobs) console.log(`    pipeline=${j.status} ai_canary=${j.ai_canary} snippet="${j.canary_snippet}"`)
  console.log(`  Draft: ${alDrafts.length > 0 ? `EXISTS id=${alDrafts[0].id}` : 'NONE'}`)

  const exs = await db
    .select({ co: jobs.company_name, ti: jobs.title, sn: jobs.canary_snippet })
    .from(jobs).where(and(eq(jobs.ai_canary, true), isNotNull(jobs.canary_snippet))).limit(5)
  console.log('\n  Canary examples:')
  for (const e of exs) console.log(`    "${e.sn}" — ${e.co}`)

  // ── Top queued jobs ──────────────────────────────────────────────────────────
  console.log('\n══ TOP QUEUED JOBS ══')
  const qRows = await db
    .select({ id: jobs.id, company: jobs.company_name, title: jobs.title, ai_canary: jobs.ai_canary, fit_score: job_scores.fit_score, eligible: job_scores.eligible_from_turkey })
    .from(jobs).innerJoin(job_scores, eq(jobs.id, job_scores.job_id))
    .where(eq(jobs.status, 'queued'))
    .orderBy(desc(job_scores.fit_score)).limit(15)

  if (!qRows.length) console.log('  (none queued)')
  for (const r of qRows) {
    const hasDraft = (await db.select({ id: applications.id }).from(applications).where(eq(applications.job_id, r.id))).length > 0
    console.log(`  ${String(r.fit_score).padStart(3)}  ${r.company.slice(0,28).padEnd(28)}  ${r.title.slice(0,38).padEnd(38)}  canary=${r.ai_canary??'null'}  draft=${hasDraft}  ${r.id}`)
  }

  // ── (d) ATS stats ────────────────────────────────────────────────────────────
  console.log('\n══ (d) JOBS BY SOURCE ══')
  const srcCounts = await db
    .select({ source: jobs.source, n: sql<number>`count(*)::int` })
    .from(jobs).groupBy(jobs.source).orderBy(desc(sql<number>`count(*)`))
  for (const s of srcCounts) console.log(`  ${(s.source ?? 'null').padEnd(24)} ${s.n}`)

  const atsCounts = await db
    .select({ t: companies.ats_type, n: sql<number>`count(*)::int` })
    .from(companies).where(eq(companies.is_active, true))
    .groupBy(companies.ats_type).orderBy(desc(sql<number>`count(*)`))
  console.log('\n  Active companies by ATS:')
  for (const a of atsCounts) console.log(`  ${(a.t ?? 'null').padEnd(24)} ${a.n}`)

  const trJobs = await db
    .select({ title: jobs.title, company: jobs.company_name, loc: jobs.location, re: jobs.remote_eligible, pa: jobs.posted_at })
    .from(jobs).innerJoin(companies, eq(jobs.company_id, companies.id))
    .where(eq(companies.is_turkish, true)).limit(1000)
  const trPass = trJobs.filter(j => passesPreFilter({ title: j.title, remote_eligible: j.re ?? null, posted_at: j.pa ?? null }))
  console.log(`\n  Turkish jobs: ${trJobs.length} total, ${trPass.length} pass pre-filter`)
  for (const j of trPass.slice(0, 10)) console.log(`    ${j.company.slice(0,22).padEnd(22)}  ${j.title.slice(0,44)}`)

  // ── SR source jobs ───────────────────────────────────────────────────────────
  const srRows = await db
    .select({ co: jobs.company_name, n: sql<number>`count(*)::int` })
    .from(jobs).where(eq(jobs.source, 'smartrecruiters'))
    .groupBy(jobs.company_name).orderBy(desc(sql<number>`count(*)`))
  console.log('\n══ SR JOBS BY COMPANY ══')
  for (const r of srRows) console.log(`  ${r.co.padEnd(30)} ${r.n}`)

  // ── (b) Rescore logs ─────────────────────────────────────────────────────────
  const { logs } = schema
  const rescoreLogs = await db
    .select({ message: logs.message, status: logs.status, created_at: logs.created_at })
    .from(logs).where(eq(logs.event_type, 'rescore')).orderBy(desc(logs.created_at)).limit(20)
  console.log('\n══ (b) RESCORE LOGS (latest 20) ══')
  if (!rescoreLogs.length) console.log('  (none)')
  for (const l of rescoreLogs) console.log(`  [${l.status}] ${l.message}`)

  // ── (f) Reply poll ───────────────────────────────────────────────────────────
  const [ta] = await db
    .select({ id: applications.id, status: applications.status, tid: applications.gmail_thread_id, sent: applications.sent_at, reply: applications.last_reply_at })
    .from(applications).where(isNotNull(applications.gmail_thread_id)).limit(1)
  console.log('\n══ (f) REPLY POLL ══')
  if (ta) console.log(`  thread=${ta.tid}  sent=${ta.sent}  last_reply=${ta.reply ?? 'null'}  status=${ta.status}`)
  else     console.log('  No sent application found')

  await client.end()
  process.exit(0)
}

main().catch(e => { console.error(e); process.exit(1) })
