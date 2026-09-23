import { db } from '@/lib/db'
import { applications, companies, cv_versions, job_scores, jobs, logs } from '@/lib/db/schema'
import { eq, desc, sql } from 'drizzle-orm'
import { passesPreFilter } from '@/lib/jobs/classify'
import { NextRequest, NextResponse } from 'next/server'

export const revalidate = 0

// GET /api/cron/status — read-only status summary, cron-secret required
export async function GET(req: NextRequest) {
  if (req.headers.get('x-cron-secret') !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const [appRows, jobStats, scoreCount, tokenSum] = await Promise.all([
    db.select({ id: applications.id, status: applications.status, gmail_thread_id: applications.gmail_thread_id, sent_at: applications.sent_at, last_reply_at: applications.last_reply_at })
      .from(applications).orderBy(desc(applications.created_at)).limit(20),
    db.select({ status: jobs.status, count: sql<number>`count(*)::int` }).from(jobs).groupBy(jobs.status),
    db.select({ n: sql<number>`count(*)::int` }).from(job_scores),
    db.select({ total: sql<number>`coalesce(sum(tokens_used),0)::int` }).from(logs).where(eq(logs.event_type, 'score')),
  ])

  const [remYes, remNo, remNull, compTotal, compActive, compTurkish, noCompId] = await Promise.all([
    db.select({ n: sql<number>`count(*)::int` }).from(jobs).where(eq(jobs.remote_eligible, true)),
    db.select({ n: sql<number>`count(*)::int` }).from(jobs).where(eq(jobs.remote_eligible, false)),
    db.select({ n: sql<number>`count(*)::int` }).from(jobs).where(sql`remote_eligible IS NULL`),
    db.select({ n: sql<number>`count(*)::int` }).from(companies),
    db.select({ n: sql<number>`count(*)::int` }).from(companies).where(eq(companies.is_active, true)),
    db.select({ n: sql<number>`count(*)::int` }).from(companies).where(eq(companies.is_turkish, true)),
    db.select({ n: sql<number>`count(*)::int` }).from(jobs).where(sql`company_id IS NULL`),
  ])

  const allForFilter = await db
    .select({ title: jobs.title, remote_eligible: jobs.remote_eligible, posted_at: jobs.posted_at })
    .from(jobs)
  const preFilterCount = allForFilter.filter(j => passesPreFilter({
    title: j.title, remote_eligible: j.remote_eligible ?? null, posted_at: j.posted_at ?? null,
  })).length

  const turkishJobs = await db
    .select({ title: jobs.title, company_name: jobs.company_name, location: jobs.location, remote_eligible: jobs.remote_eligible, posted_at: jobs.posted_at })
    .from(jobs).innerJoin(companies, eq(jobs.company_id, companies.id)).where(eq(companies.is_turkish, true)).limit(500)
  const turkPassing = turkishJobs.filter(j => passesPreFilter({
    title: j.title, remote_eligible: j.remote_eligible ?? null, posted_at: j.posted_at ?? null,
  }))

  // Top queued jobs (for cron/draft): sorted by fit_score desc
  const { inArray } = await import('drizzle-orm')
  const queuedJobRows = await db
    .select({ id: jobs.id, company: jobs.company_name, title: jobs.title })
    .from(jobs).where(eq(jobs.status, 'queued')).limit(20)
  const queuedJobIds = queuedJobRows.map(j => j.id)
  const queuedScores = queuedJobIds.length > 0
    ? await db.select({ job_id: job_scores.job_id, fit_score: job_scores.fit_score })
        .from(job_scores).where(inArray(job_scores.job_id, queuedJobIds))
    : []
  const scoreByJobId = new Map(queuedScores.map(s => [s.job_id, s.fit_score]))
  const queuedJobs = queuedJobRows
    .map(j => ({ id: j.id, company: j.company, title: j.title, fit_score: scoreByJobId.get(j.id) ?? null }))
    .sort((a, b) => (b.fit_score ?? 0) - (a.fit_score ?? 0))

  const cvRows = await db
    .select({ variant: cv_versions.variant, version: cv_versions.version, approved: cv_versions.approved, filename: cv_versions.filename, created_at: cv_versions.created_at })
    .from(cv_versions).orderBy(desc(cv_versions.created_at))

  const recentLogs = await db
    .select({ event_type: logs.event_type, status: logs.status, message: logs.message, created_at: logs.created_at, tokens_used: logs.tokens_used })
    .from(logs).orderBy(desc(logs.created_at)).limit(10)

  const totalTokens = Number(tokenSum[0].total)
  const approxCostUsd = (totalTokens * 0.85 * (1 / 1e6) + totalTokens * 0.15 * (5 / 1e6)).toFixed(5)

  return NextResponse.json({
    applications: appRows,
    jobPipeline: Object.fromEntries(jobStats.map(s => [s.status ?? 'null', s.count])),
    scoring: { scoreCount: scoreCount[0].n, totalTokens, approxCostUsd },
    remote: { yes: remYes[0].n, no: remNo[0].n, 'null': remNull[0].n, preFilterPass: preFilterCount },
    turkish: {
      total: turkishJobs.length,
      passing: turkPassing.length,
      examples: turkPassing.slice(0, 10).map(j => ({ title: j.title, company: j.company_name, location: j.location, re: j.remote_eligible })),
    },
    queuedJobs,
    cvVersions: cvRows,
    companies: { total: compTotal[0].n, active: compActive[0].n, turkish: compTurkish[0].n, jobsWithNoCompanyId: noCompId[0].n },
    recentLogs,
  })
}
