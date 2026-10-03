/**
 * POST /api/apply/create-job
 * Creates (or retrieves) a job record from a manual ATS URL, scores it, and
 * returns the job ID + score so the Apply Assistant can proceed.
 *
 * Body: {
 *   url:          string   — ATS application URL
 *   title:        string   — job title (scraped by client)
 *   company_name: string   — company name (scraped by client)
 *   description?: string   — job description text (scraped by client, optional)
 *   location?:    string   — job location string (optional)
 * }
 */
import { db } from '@/lib/db'
import { jobs, job_scores, companies, profile } from '@/lib/db/schema'
import { eq, or, and, ilike } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { cronSecretValid } from '@/lib/auth/cron-secret'
import { scoreJob } from '@/lib/claude/score'
import { buildProfileText } from '@/lib/claude/profile'
import { passesPreFilter } from '@/lib/jobs/classify'

export async function POST(req: NextRequest) {
  if (!cronSecretValid(req.headers.get('x-cron-secret'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const body = await req.json() as {
    url: string
    title: string
    company_name: string
    description?: string
    location?: string
  }

  const { url, title, company_name, description = '', location = 'Remote' } = body

  if (!url || !title || !company_name) {
    return NextResponse.json({ error: 'url, title, company_name are required' }, { status: 400 })
  }

  // ── Look for an existing job with this URL ───────────────────────────────────
  const existing = await db
    .select({ id: jobs.id, title: jobs.title, company_name: jobs.company_name, status: jobs.status, ai_canary: jobs.ai_canary, canary_snippet: jobs.canary_snippet })
    .from(jobs)
    .where(or(eq(jobs.apply_url, url), eq(jobs.direct_apply_url, url)))
    .limit(1)

  let jobId: string
  let isExisting = false

  if (existing[0]) {
    jobId = existing[0].id
    isExisting = true
  } else {
    // Resolve company_id if the company is already in our DB
    const companyRow = await db
      .select({ id: companies.id, is_turkish: companies.is_turkish })
      .from(companies)
      .where(ilike(companies.name, company_name))
      .limit(1)

    // Insert new job with source='manual'
    const inserted = await db.insert(jobs).values({
      company_name,
      title,
      location,
      description,
      apply_url:        url,
      direct_apply_url: url,
      direct_apply_source: 'manual',
      source:           'manual',
      status:           'new',
      remote_eligible:  null,
      employment_type:  'full-time',
      external_id:      `manual-${Date.now()}`,
      company_id:       companyRow[0]?.id ?? null,
    }).returning({ id: jobs.id })

    if (!inserted[0]) {
      return NextResponse.json({ error: 'Failed to create job record' }, { status: 500 })
    }
    jobId = inserted[0].id
  }

  // ── Check for existing score ─────────────────────────────────────────────────
  const existingScore = await db
    .select()
    .from(job_scores)
    .where(eq(job_scores.job_id, jobId))
    .limit(1)

  if (existingScore[0]) {
    const job = existing[0] ?? { title, company_name, ai_canary: null, canary_snippet: null }
    return NextResponse.json({
      ok:                  true,
      jobId,
      title:               job.title ?? title,
      company_name:        job.company_name ?? company_name,
      fit_score:           existingScore[0].fit_score,
      eligible_from_turkey: existingScore[0].eligible_from_turkey,
      seniority_match:     existingScore[0].seniority_match,
      reason:              existingScore[0].reason,
      matching_skills:     existingScore[0].matching_skills ?? [],
      missing_skills:      existingScore[0].missing_skills ?? [],
      red_flags:           existingScore[0].red_flags ?? [],
      ai_canary:           job.ai_canary ?? false,
      canary_snippet:      job.canary_snippet ?? null,
      existing:            isExisting,
    })
  }

  // ── Score the job ─────────────────────────────────────────────────────────────
  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({
      ok: true, jobId, title, company_name,
      fit_score: null, eligible_from_turkey: null,
      seniority_match: null, reason: 'AI disabled', matching_skills: [], missing_skills: [], red_flags: [],
      ai_canary: false, canary_snippet: null, existing: isExisting,
    })
  }

  const profileRows = await db.select().from(profile).limit(1)
  const p = profileRows[0]
  if (!p) {
    return NextResponse.json({ error: 'Profile not found' }, { status: 500 })
  }
  const profileText = buildProfileText(p)

  let scoreResult
  try {
    scoreResult = await scoreJob(profileText, { title, company_name, location, description })
  } catch (e: unknown) {
    return NextResponse.json({ error: `Scoring failed: ${(e as Error).message}` }, { status: 500 })
  }

  // Save score + update job status
  await db.insert(job_scores).values({
    job_id:               jobId,
    fit_score:            scoreResult.fit_score,
    eligible_from_turkey: scoreResult.eligible_from_turkey,
    seniority_match:      scoreResult.seniority_match,
    matching_skills:      scoreResult.matching_skills,
    missing_skills:       scoreResult.missing_skills,
    red_flags:            scoreResult.red_flags,
    reason:               scoreResult.reason,
    tokens_used:          scoreResult.tokens_used,
    scored_by:            'haiku',
  }).onConflictDoNothing()

  // Pre-filter check to set final status
  const jobRow = await db.select().from(jobs).where(eq(jobs.id, jobId)).limit(1)
  const fullJob = jobRow[0]
  if (fullJob) {
    const passes = passesPreFilter({ ...fullJob, source: 'manual' })
    const gated  = scoreResult.fit_score >= 50 &&
                   ['yes', 'likely'].includes(scoreResult.eligible_from_turkey)
    const newStatus = (passes && gated) ? 'queued' : 'scored'
    await db.update(jobs).set({
      status:       newStatus,
      ai_canary:    scoreResult.ai_canary,
      canary_snippet: scoreResult.canary_snippet,
    }).where(eq(jobs.id, jobId))
  }

  return NextResponse.json({
    ok:                  true,
    jobId,
    title,
    company_name,
    fit_score:           scoreResult.fit_score,
    eligible_from_turkey: scoreResult.eligible_from_turkey,
    seniority_match:     scoreResult.seniority_match,
    reason:              scoreResult.reason,
    matching_skills:     scoreResult.matching_skills,
    missing_skills:      scoreResult.missing_skills,
    red_flags:           scoreResult.red_flags,
    ai_canary:           scoreResult.ai_canary,
    canary_snippet:      scoreResult.canary_snippet,
    existing:            isExisting,
  })
}
