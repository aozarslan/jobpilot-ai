import { db } from '@/lib/db'
import { jobs, job_scores } from '@/lib/db/schema'
import { eq, sql } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { passesPreFilter } from '@/lib/jobs/classify'

// POST /api/cron/rescue-eligible
// Finds skipped jobs with eligible_from_turkey IN ('yes', 'likely') AND fit_score >= 60
// Re-applies passesPreFilter and company blacklist checks.
// If passes, moves to 'queued'.
export async function POST(req: NextRequest) {
  const cronSecret = req.headers.get('x-cron-secret')
  if (cronSecret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // Load company blacklist
  const blacklistRows = await db.execute(sql`
    SELECT lower(name) AS name FROM companies WHERE is_active = false
  `)
  const blacklisted = new Set<string>(
    (blacklistRows as unknown as { name: string }[]).map(r => r.name)
  )

  // Load 90-day company cooldown
  const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000)
  const cooldownRows = await db.execute(sql`
    SELECT DISTINCT lower(j.company_name) AS company_name
    FROM applications a
    JOIN jobs j ON j.id = a.job_id
    WHERE a.status IN ('sent', 'applied_via_ats', 'replied', 'interview', 'review_manually')
    AND COALESCE(a.sent_at, a.created_at) >= ${ninetyDaysAgo.toISOString()}
    UNION
    SELECT DISTINCT lower(c.name) AS company_name
    FROM applications a
    JOIN companies c ON c.id = a.company_id
    WHERE a.status IN ('sent', 'applied_via_ats', 'replied', 'interview', 'review_manually')
    AND COALESCE(a.sent_at, a.created_at) >= ${ninetyDaysAgo.toISOString()}
  `)
  const cooldown = new Set<string>(
    (cooldownRows as unknown as { company_name: string }[]).map(r => r.company_name)
  )

  // Find skipped jobs with eligible='yes' or 'likely' AND score >= 60
  const candidates = await db
    .select({
      id: jobs.id,
      title: jobs.title,
      company_name: jobs.company_name,
      location: jobs.location,
      remote_eligible: jobs.remote_eligible,
      posted_at: jobs.posted_at,
      first_seen_at: jobs.first_seen_at,
      source: jobs.source,
      fit_score: job_scores.fit_score,
      eligible_from_turkey: job_scores.eligible_from_turkey,
    })
    .from(jobs)
    .innerJoin(job_scores, eq(job_scores.job_id, jobs.id))
    .where(sql`
      ${jobs.status} = 'skipped'
      AND ${job_scores.eligible_from_turkey} IN ('yes', 'likely')
      AND ${job_scores.fit_score} >= 50
    `)

  const rescued: Array<{ id: string; company: string; title: string; score: number; eligible: string; skipReason?: string }> = []
  const stillSkipped: Array<{ id: string; company: string; title: string; score: number; reason: string }> = []

  for (const job of candidates) {
    // Check blacklist
    if (blacklisted.has(job.company_name.toLowerCase())) {
      stillSkipped.push({ id: job.id, company: job.company_name, title: job.title, score: job.fit_score ?? 0, reason: 'blacklisted' })
      continue
    }
    // Check cooldown
    if (cooldown.has(job.company_name.toLowerCase())) {
      stillSkipped.push({ id: job.id, company: job.company_name, title: job.title, score: job.fit_score ?? 0, reason: 'cooldown_90d' })
      continue
    }
    // Re-apply pre-filter
    if (!passesPreFilter({
      title: job.title,
      remote_eligible: job.remote_eligible,
      posted_at: job.posted_at,
      first_seen_at: job.first_seen_at,
      source: job.source ?? undefined,
    })) {
      stillSkipped.push({ id: job.id, company: job.company_name, title: job.title, score: job.fit_score ?? 0, reason: 'fails_prefilter' })
      continue
    }

    // Rescue: move to queued
    await db.update(jobs).set({ status: 'queued' }).where(eq(jobs.id, job.id))
    rescued.push({
      id: job.id,
      company: job.company_name,
      title: job.title,
      score: job.fit_score ?? 0,
      eligible: job.eligible_from_turkey ?? 'unclear',
    })
  }

  return NextResponse.json({
    ok: true,
    candidates: candidates.length,
    rescued: rescued.length,
    still_skipped: stillSkipped.length,
    rescued_jobs: rescued,
    still_skipped_jobs: stillSkipped,
  })
}
