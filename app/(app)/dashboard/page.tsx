import { db } from '@/lib/db'
import { jobs, job_scores, applications, profile } from '@/lib/db/schema'
import { eq, sql } from 'drizzle-orm'
import { DashboardClient } from './client'

export const revalidate = 0

export default async function DashboardPage() {
  // Top 10 queued jobs: one per company, highest score first (score ≥ 50, eligible yes/likely)
  type QueueRow = {
    id: string; company_id: string | null; company_name: string; title: string; location: string | null
    remote_eligible: boolean | null; apply_url: string | null; direct_apply_url: string | null; source: string | null
    salary_min: number | null; salary_max: number | null; salary_currency: string
    description: string | null; ai_canary: boolean | null; canary_snippet: string | null
    ingested_at: Date | null; hires_emea_evidence: string | null
  }
  const rawQueueRows = await db.execute(sql`
    SELECT sub.id, sub.company_id, sub.company_name, sub.title, sub.location,
           sub.remote_eligible, sub.apply_url, sub.direct_apply_url, sub.source,
           sub.salary_min, sub.salary_max, sub.salary_currency,
           sub.description, sub.ai_canary, sub.canary_snippet,
           sub.ingested_at, sub.hires_emea_evidence
    FROM (
      SELECT DISTINCT ON (lower(j.company_name))
        j.id, j.company_id, j.company_name, j.title, j.location,
        j.remote_eligible, j.apply_url, j.direct_apply_url, j.source,
        j.salary_min, j.salary_max, j.salary_currency,
        j.description, j.ai_canary, j.canary_snippet,
        j.ingested_at, c.hires_emea_evidence,
        js.fit_score
      FROM jobs j
      LEFT JOIN companies c ON j.company_id = c.id
      LEFT JOIN job_scores js ON js.job_id = j.id
      WHERE j.status = 'queued'
      ORDER BY lower(j.company_name), js.fit_score DESC NULLS LAST
    ) sub
    ORDER BY sub.fit_score DESC NULLS LAST
    LIMIT 10
  `)
  const jobRows = rawQueueRows as unknown as QueueRow[]

  // Load scores and applications for these jobs
  const jobIds = jobRows.map(j => j.id)

  const [scoreRows, appRows] = await Promise.all([
    jobIds.length
      ? db.select().from(job_scores).where(sql`${job_scores.job_id} = ANY(${sql.raw(`ARRAY[${jobIds.map(id => `'${id}'`).join(',')}]::uuid[]`)})`)
      : [],
    jobIds.length
      ? db.select().from(applications).where(sql`${applications.job_id} = ANY(${sql.raw(`ARRAY[${jobIds.map(id => `'${id}'`).join(',')}]::uuid[]`)})`)
      : [],
  ])

  // Merge scores and applications into job rows
  const scoreMap = new Map(scoreRows.map(s => [s.job_id, s]))
  const appMap = new Map<string, typeof appRows[0][]>()
  for (const a of appRows) {
    if (!a.job_id) continue
    if (!appMap.has(a.job_id)) appMap.set(a.job_id, [])
    appMap.get(a.job_id)!.push(a)
  }

  const enrichedJobs = jobRows.map(j => ({
    ...j,
    job_scores: scoreMap.get(j.id) ? [scoreMap.get(j.id)] : [],
    applications: appMap.get(j.id) ?? [],
  }))

  // Follow-ups due: sent > 7 days ago, no reply
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)

  // Load pipeline counts + profile + follow-ups + recent replies
  const [jobCountRows, appCountRows, profileRows, followUpRows, recentReplyRows] = await Promise.all([
    db.select({ status: jobs.status, count: sql<number>`count(*)` }).from(jobs).groupBy(jobs.status),
    db.select({ status: applications.status, count: sql<number>`count(*)` }).from(applications).groupBy(applications.status),
    db.select({
      github_url:   profile.github_url,
      linkedin_url: profile.linkedin_url,
      answer_bank:  profile.answer_bank,
    }).from(profile).limit(1),
    // Follow-ups: sent > 7 days ago, no reply, status in (sent, applied_via_ats)
    db.execute(sql`
      SELECT a.id, j.company_name, j.title, a.sent_at, a.status
      FROM applications a
      JOIN jobs j ON j.id = a.job_id
      WHERE a.status IN ('sent', 'applied_via_ats')
        AND a.sent_at < ${sevenDaysAgo.toISOString()}
        AND a.last_reply_at IS NULL
      ORDER BY a.sent_at ASC
      LIMIT 10
    `),
    // Recent replies: status=replied in last 7 days
    db.execute(sql`
      SELECT a.id, j.company_name, j.title, a.status, a.updated_at
      FROM applications a
      JOIN jobs j ON j.id = a.job_id
      WHERE a.status IN ('replied', 'interview')
        AND a.updated_at >= ${weekAgo.toISOString()}
      ORDER BY a.updated_at DESC
      LIMIT 5
    `),
  ])

  const counts: Record<string, number> = {}
  for (const r of jobCountRows) if (r.status) counts[r.status] = Number(r.count)
  for (const r of appCountRows) if (r.status) counts[r.status] = Number(r.count)

  // Week applied count
  const weekAppliedRows = await db.execute(sql`
    SELECT count(*) AS cnt FROM applications
    WHERE status IN ('sent', 'applied_via_ats', 'replied', 'interview')
    AND created_at >= ${weekAgo.toISOString()}
  `)
  const weekApplied = Number((weekAppliedRows as unknown as { cnt: string }[])[0]?.cnt ?? 0)
  const totalApplied = (appCountRows
    .filter(r => ['sent', 'applied_via_ats', 'replied', 'interview'].includes(r.status ?? ''))
    .reduce((s, r) => s + Number(r.count), 0))

  const p = profileRows[0]
  const ab = (p?.answer_bank ?? {}) as Record<string, string>
  const answerKit = p ? {
    github_url:          p.github_url          ?? '',
    linkedin_url:        p.linkedin_url         ?? '',
    location_timezone:   ab.location_timezone   ?? '',
    work_authorization:  ab.work_authorization  ?? '',
    heard_about:         ab.heard_about         ?? '',
    proud_project:       ab.proud_project       ?? '',
    notice_period:       ab.notice_period       ?? '',
    salary_expectations: ab.salary_expectations ?? '',
    portfolio_url:       ab.portfolio_url       ?? '',
  } : null

  type FollowUpRow = { id: string; company_name: string; title: string; sent_at: string; status: string }
  type ReplyRow = { id: string; company_name: string; title: string; status: string; updated_at: string }

  return (
    <DashboardClient
      jobs={enrichedJobs as Parameters<typeof DashboardClient>[0]['jobs']}
      counts={counts}
      answerKit={answerKit}
      followUps={followUpRows as unknown as FollowUpRow[]}
      recentReplies={recentReplyRows as unknown as ReplyRow[]}
      weekApplied={weekApplied}
      totalApplied={totalApplied}
    />
  )
}
