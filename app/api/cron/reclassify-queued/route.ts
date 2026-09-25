import { db } from '@/lib/db'
import { jobs, job_scores, applications } from '@/lib/db/schema'
import { eq, sql } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { passesPreFilter } from '@/lib/jobs/classify'

// POST /api/cron/reclassify-queued
// Re-applies the latest classify rules and eligibility requirements to all queued jobs.
// Moves ineligible jobs to 'skipped' or 'same_company_hold' and reports what changed.
export async function POST(req: NextRequest) {
  const cronSecret = req.headers.get('x-cron-secret')
  if (cronSecret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // Build 90-day company cooldown set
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
  const cooldownCompanies = new Set<string>(
    (cooldownRows as unknown as { company_name: string }[]).map(r => r.company_name)
  )

  // Load all queued jobs with their scores
  const queuedJobs = await db
    .select({
      id: jobs.id, title: jobs.title, company_name: jobs.company_name,
      location: jobs.location, remote_eligible: jobs.remote_eligible,
      posted_at: jobs.posted_at, first_seen_at: jobs.first_seen_at, source: jobs.source,
      fit_score: job_scores.fit_score,
      eligible_from_turkey: job_scores.eligible_from_turkey,
    })
    .from(jobs)
    .leftJoin(job_scores, eq(job_scores.job_id, jobs.id))
    .where(eq(jobs.status, 'queued'))

  const dropped: Array<{ id: string; company: string; title: string; reason: string }> = []
  const kept: Array<{ id: string; company: string; title: string; score: number | null }> = []

  for (const job of queuedJobs) {
    let dropReason: string | null = null

    // 1. Company cooldown
    if (cooldownCompanies.has(job.company_name.toLowerCase())) {
      dropReason = 'company_cooldown_90d'
      await db.update(jobs).set({ status: 'same_company_hold' }).where(eq(jobs.id, job.id))
    }

    // 2. New title-level filters (DevRel, design engineer, AI tutor, geo title, etc.)
    if (!dropReason && !passesPreFilter({
      title: job.title,
      remote_eligible: job.remote_eligible,
      posted_at: job.posted_at,
      first_seen_at: job.first_seen_at,
      source: job.source ?? undefined,
    })) {
      dropReason = 'fails_prefilter'
      await db.update(jobs).set({ status: 'skipped' }).where(eq(jobs.id, job.id))
    }

    // 3. Eligibility gate: must have eligible_from_turkey in ('yes', 'likely')
    if (!dropReason && job.eligible_from_turkey && !['yes', 'likely'].includes(job.eligible_from_turkey)) {
      dropReason = `eligible=${job.eligible_from_turkey}`
      await db.update(jobs).set({ status: 'skipped' }).where(eq(jobs.id, job.id))
    }

    if (dropReason) {
      dropped.push({ id: job.id, company: job.company_name, title: job.title, reason: dropReason })
    } else {
      kept.push({ id: job.id, company: job.company_name, title: job.title, score: job.fit_score })
    }
  }

  return NextResponse.json({
    ok: true,
    total_queued: queuedJobs.length,
    dropped: dropped.length,
    kept: kept.length,
    cooldown_companies: [...cooldownCompanies],
    dropped_jobs: dropped,
    kept_jobs: kept,
  })
}
