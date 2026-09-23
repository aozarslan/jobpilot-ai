import { db } from '@/lib/db'
import { profile, preferences, jobs, job_scores, logs } from '@/lib/db/schema'
import { eq, inArray, sql, and, isNull, or } from 'drizzle-orm'
import { getSession } from '@/lib/auth/session'
import { NextRequest, NextResponse } from 'next/server'
import { scoreJob, AiDisabledError } from '@/lib/claude/score'
import { passesPreFilter } from '@/lib/jobs/classify'

// claude-haiku-4-5-20251001 pricing: $1.00/1M input, $5.00/1M output
const INPUT_COST_PER_TOKEN  = 1.00 / 1_000_000
const OUTPUT_COST_PER_TOKEN = 5.00 / 1_000_000
// Estimate: ~1700 input + ~300 output tokens per job
const ESTIMATED_COST_PER_JOB = 1700 * INPUT_COST_PER_TOKEN + 300 * OUTPUT_COST_PER_TOKEN

const DAILY_BUDGET_USD = parseFloat(process.env.AI_DAILY_BUDGET_USD ?? '2')
const MAX_PER_RUN      = 100

// POST /api/jobs/score
export async function POST(req: NextRequest) {
  const cronSecret = req.headers.get('x-cron-secret')
  if (cronSecret !== process.env.CRON_SECRET) {
    const session = await getSession()
    if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const body = await req.json().catch(() => ({}))
  const jobIds: string[] | undefined = body.jobIds
  const isTestRun: boolean = body.testRun === true   // testRun: true → 20 jobs, verbose output
  const TEST_LIMIT = 20

  if (!process.env.ANTHROPIC_API_KEY) {
    await db.insert(logs).values({
      event_type: 'score', source: 'claude', status: 'skipped',
      message: 'Skipped: AI disabled (ANTHROPIC_API_KEY not set)',
    })
    return NextResponse.json({ ok: true, scored: 0, queued: 0, message: 'AI disabled: ANTHROPIC_API_KEY not set' })
  }

  // ── Daily budget check ────────────────────────────────────────────────────
  const todayStart = new Date()
  todayStart.setHours(0, 0, 0, 0)

  const [{ todayTokens }] = await db
    .select({ todayTokens: sql<number>`coalesce(sum(tokens_used), 0)` })
    .from(logs)
    .where(and(eq(logs.event_type, 'score'), sql`created_at >= ${todayStart.toISOString()}`))

  const spentToday = Number(todayTokens) * INPUT_COST_PER_TOKEN  // rough estimate (input-only is conservative)
  if (spentToday >= DAILY_BUDGET_USD) {
    await db.insert(logs).values({
      event_type: 'score', source: 'claude', status: 'skipped',
      message: `Daily budget exhausted: ~$${spentToday.toFixed(4)} spent of $${DAILY_BUDGET_USD} limit`,
    })
    return NextResponse.json({ ok: true, scored: 0, queued: 0, message: `Daily budget limit reached ($${DAILY_BUDGET_USD})` })
  }

  const remainingBudget = DAILY_BUDGET_USD - spentToday
  const maxFromBudget   = Math.floor(remainingBudget / ESTIMATED_COST_PER_JOB)
  const runLimit        = isTestRun
    ? Math.min(TEST_LIMIT, maxFromBudget)
    : Math.min(MAX_PER_RUN, maxFromBudget)

  if (runLimit <= 0) {
    return NextResponse.json({ ok: true, scored: 0, queued: 0, message: 'Budget too low for this run' })
  }

  // ── Fetch profile ─────────────────────────────────────────────────────────
  const profileRows = await db.select().from(profile).limit(1)
  const profileData  = profileRows[0]
  if (!profileData) return NextResponse.json({ error: 'No profile found. Set up your profile first.' }, { status: 400 })

  const prefsRows = await db
    .select({ blacklisted_companies: preferences.blacklisted_companies })
    .from(preferences)
    .limit(1)
  const blacklist: string[] = prefsRows[0]?.blacklisted_companies ?? []
  const profileText = buildProfileText(profileData)

  // ── Fetch candidate jobs ──────────────────────────────────────────────────
  let jobRows
  if (jobIds?.length) {
    jobRows = await db.select().from(jobs).where(inArray(jobs.id, jobIds)).limit(runLimit)
  } else {
    // All new jobs, filter to pre-filter passing, prioritised: remote=yes first, then newest
    const newJobs = await db
      .select()
      .from(jobs)
      .where(and(
        eq(jobs.status, 'new'),
        or(eq(jobs.remote_eligible, true), isNull(jobs.remote_eligible))
      ))
      .orderBy(sql`remote_eligible desc nulls last, posted_at desc nulls last`)
      .limit(runLimit * 5) // over-fetch to account for pre-filter rejections

    jobRows = newJobs.filter(j => passesPreFilter({
      title: j.title,
      remote_eligible: j.remote_eligible,
      posted_at: j.posted_at,
      first_seen_at: j.first_seen_at,
      source: j.source,
    })).slice(0, runLimit)
  }

  if (!jobRows.length) return NextResponse.json({ ok: true, scored: 0, message: 'No eligible jobs to score' })

  // ── Score loop ────────────────────────────────────────────────────────────
  let scored = 0
  let queued = 0
  let totalTokens = 0
  const errors: Array<{ job_id: string; error: string }> = []
  const details: Array<{
    job_id: string; company: string; title: string; location: string | null
    fit_score: number; eligible_from_turkey: string; seniority_match: string
    reason: string; tokens: number
  }> = []

  for (const job of jobRows) {
    await db.update(jobs).set({ status: 'scoring' }).where(eq(jobs.id, job.id))

    try {
      if (blacklist.some(b => job.company_name.toLowerCase().includes(b.toLowerCase()))) {
        await db.update(jobs).set({ status: 'skipped' }).where(eq(jobs.id, job.id))
        continue
      }

      const result = await scoreJob(profileText, {
        ...job,
        location:    job.location    ?? '',
        description: job.description ?? '',
      })
      totalTokens += result.tokens_used

      // Persist canary flag on the job row itself
      if (result.ai_canary) {
        await db.update(jobs)
          .set({ ai_canary: result.ai_canary, canary_snippet: result.canary_snippet })
          .where(eq(jobs.id, job.id))
      }

      await db.insert(job_scores).values({
        job_id:               job.id,
        fit_score:            result.fit_score,
        eligible_from_turkey: result.eligible_from_turkey,
        seniority_match:      result.seniority_match,
        matching_skills:      result.matching_skills,
        missing_skills:       result.missing_skills,
        red_flags:            result.red_flags,
        reason:               result.reason,
        tokens_used:          result.tokens_used,
        scored_at:            new Date(),
      }).onConflictDoUpdate({
        target: job_scores.job_id,
        set: {
          fit_score:            result.fit_score,
          eligible_from_turkey: result.eligible_from_turkey,
          seniority_match:      result.seniority_match,
          matching_skills:      result.matching_skills,
          missing_skills:       result.missing_skills,
          red_flags:            result.red_flags,
          reason:               result.reason,
          tokens_used:          result.tokens_used,
          scored_at:            new Date(),
        },
      })

      const shouldQueue = result.fit_score >= 65 && result.eligible_from_turkey !== 'no'
      const newStatus   = shouldQueue ? 'queued' : 'skipped'
      await db.update(jobs).set({ status: newStatus }).where(eq(jobs.id, job.id))
      if (shouldQueue) queued++
      scored++

      if (isTestRun) {
        details.push({
          job_id: job.id, company: job.company_name, title: job.title, location: job.location,
          fit_score: result.fit_score, eligible_from_turkey: result.eligible_from_turkey,
          seniority_match: result.seniority_match, reason: result.reason,
          tokens: result.tokens_used,
        })
      }

      // Per-job budget check
      const costSoFar = totalTokens * INPUT_COST_PER_TOKEN
      if (spentToday + costSoFar >= DAILY_BUDGET_USD) break

    } catch (err) {
      if (err instanceof AiDisabledError) {
        await db.update(jobs).set({ status: 'new' }).where(eq(jobs.id, job.id))
        break
      }
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`Score error for job ${job.id}:`, err)
      errors.push({ job_id: job.id, error: msg })
      await db.update(jobs).set({ status: 'new' }).where(eq(jobs.id, job.id))
    }
  }

  // Rough split: ~85% input, ~15% output of totalTokens
  const estimatedCost = (totalTokens * 0.85 * INPUT_COST_PER_TOKEN + totalTokens * 0.15 * OUTPUT_COST_PER_TOKEN).toFixed(4)

  await db.insert(logs).values({
    event_type:  'score',
    source:      'claude',
    status:      'success',
    message:     `Scored ${scored}, ${queued} queued. ~$${estimatedCost}`,
    tokens_used: totalTokens,
    metadata:    { scored, queued, totalTokens, estimatedCost },
  })

  return NextResponse.json({
    ok: true, scored, queued, totalTokens, estimatedCost,
    ...(isTestRun && { details }),
    ...(isTestRun && errors.length > 0 && { errors }),
  })
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildProfileText(profile: any): string {
  const lines: string[] = [
    `Name: ${profile.full_name}`,
    `Title: ${profile.title}`,
    `Location: ${profile.location}`,
    `Summary: ${profile.summary}`,
    '',
    'SKILLS:',
    `Languages: ${profile.skills?.languages?.join(', ')}`,
    `Backend: ${profile.skills?.backend?.join(', ')}`,
    `Frontend: ${profile.skills?.frontend?.join(', ')}`,
    `AI/ML: ${profile.skills?.ai_ml?.join(', ')}`,
    `Databases: ${profile.skills?.databases?.join(', ')}`,
    `DevOps: ${profile.skills?.devops?.join(', ')}`,
    '',
    'EXPERIENCE:',
  ]

  for (const exp of profile.experience ?? []) {
    lines.push(`${exp.role} at ${exp.company} (${exp.start}–${exp.end ?? 'Present'}) ${exp.remote ? '[Remote]' : ''}`)
    for (const b of exp.bullets ?? []) lines.push(`  • ${b}`)
  }

  lines.push('', 'EDUCATION:')
  for (const edu of profile.education ?? []) {
    lines.push(`${edu.degree} in ${edu.field}, ${edu.institution} (${edu.start}–${edu.end ?? 'Present'})`)
  }

  lines.push('', 'PROJECTS:')
  for (const proj of profile.projects ?? []) {
    lines.push(`${proj.name}: ${proj.description} [${proj.tech?.join(', ')}]`)
  }

  return lines.join('\n')
}
