import { db } from '@/lib/db'
import { profile, preferences, jobs, job_scores, logs } from '@/lib/db/schema'
import { eq, inArray, desc, sql } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { scoreJob } from '@/lib/claude/score'

const INPUT_COST_PER_TOKEN  = 1.00 / 1_000_000
const OUTPUT_COST_PER_TOKEN = 5.00 / 1_000_000

// POST /api/cron/rescore — re-score the N most recently scored jobs and return before/after
// Body: { limit?: number }  (default 20)
export async function POST(req: NextRequest) {
  if (req.headers.get('x-cron-secret') !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const body = await req.json().catch(() => ({}))
  const limit: number = typeof body.limit === 'number' ? body.limit : 20

  const profileRows = await db.select().from(profile).limit(1)
  if (!profileRows[0]) return NextResponse.json({ error: 'No profile' }, { status: 400 })

  const prefsRows = await db.select({ blacklisted_companies: preferences.blacklisted_companies }).from(preferences).limit(1)
  const blacklist: string[] = prefsRows[0]?.blacklisted_companies ?? []
  const profileText = buildProfileText(profileRows[0])

  // Get most recently scored jobs (with their previous scores)
  const recentScores = await db
    .select({
      job_id:               job_scores.job_id,
      old_fit_score:        job_scores.fit_score,
      old_seniority_match:  job_scores.seniority_match,
      old_eligible:         job_scores.eligible_from_turkey,
      old_reason:           job_scores.reason,
    })
    .from(job_scores)
    .orderBy(desc(job_scores.scored_at))
    .limit(limit)

  if (!recentScores.length) {
    return NextResponse.json({ ok: true, message: 'No scored jobs found' })
  }

  const jobIds = recentScores.map(s => s.job_id!).filter(Boolean)
  const jobRows = await db.select().from(jobs).where(inArray(jobs.id, jobIds))
  const jobMap = new Map(jobRows.map(j => [j.id, j]))
  const scoreMap = new Map(recentScores.map(s => [s.job_id!, s]))

  const results = []
  let totalTokens = 0

  for (const jobId of jobIds) {
    const job = jobMap.get(jobId)
    if (!job) continue
    if (blacklist.some(b => job.company_name.toLowerCase().includes(b.toLowerCase()))) continue

    try {
      const result = await scoreJob(profileText, {
        ...job,
        location:    job.location    ?? '',
        description: job.description ?? '',
      })
      totalTokens += result.tokens_used

      // Persist canary flag
      if (result.ai_canary) {
        await db.update(jobs)
          .set({ ai_canary: result.ai_canary, canary_snippet: result.canary_snippet })
          .where(eq(jobs.id, jobId))
      }

      // Update score
      await db.update(job_scores).set({
        fit_score:            result.fit_score,
        eligible_from_turkey: result.eligible_from_turkey,
        seniority_match:      result.seniority_match,
        matching_skills:      result.matching_skills,
        missing_skills:       result.missing_skills,
        red_flags:            result.red_flags,
        reason:               result.reason,
        tokens_used:          result.tokens_used,
        scored_at:            new Date(),
      }).where(eq(job_scores.job_id, jobId))

      // Update job status based on new score
      const shouldQueue = result.fit_score >= 65 && result.eligible_from_turkey !== 'no'
      await db.update(jobs).set({ status: shouldQueue ? 'queued' : 'skipped' }).where(eq(jobs.id, jobId))

      const old = scoreMap.get(jobId)!
      results.push({
        company: job.company_name,
        title: job.title,
        old_fit_score:       old.old_fit_score,
        new_fit_score:       result.fit_score,
        delta:               result.fit_score - (old.old_fit_score ?? 0),
        old_seniority:       old.old_seniority_match,
        new_seniority:       result.seniority_match,
        old_eligible:        old.old_eligible,
        new_eligible:        result.eligible_from_turkey,
        old_reason:          old.old_reason,
        new_reason:          result.reason,
        ai_canary:           result.ai_canary,
        tokens:              result.tokens_used,
      })
    } catch (err) {
      results.push({
        company: jobMap.get(jobId)?.company_name ?? '?',
        title: jobMap.get(jobId)?.title ?? '?',
        error: (err as Error).message,
      })
    }
  }

  const estimatedCost = (totalTokens * 0.85 * INPUT_COST_PER_TOKEN + totalTokens * 0.15 * OUTPUT_COST_PER_TOKEN).toFixed(4)

  await db.insert(logs).values({
    event_type: 'score', source: 'claude', status: 'success',
    message: `Re-scored ${results.length} jobs. ~$${estimatedCost}`,
    tokens_used: totalTokens,
    metadata: { rescored: results.length, totalTokens, estimatedCost },
  })

  return NextResponse.json({ ok: true, rescored: results.length, totalTokens, estimatedCostUsd: estimatedCost, results })
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildProfileText(p: any): string {
  const lines = [
    `Name: ${p.full_name}`, `Title: ${p.title}`, `Location: ${p.location}`,
    `Summary: ${p.summary}`, '', 'SKILLS:',
    `Languages: ${p.skills?.languages?.join(', ')}`,
    `Backend: ${p.skills?.backend?.join(', ')}`,
    `Frontend: ${p.skills?.frontend?.join(', ')}`,
    `AI/ML: ${p.skills?.ai_ml?.join(', ')}`,
    `Databases: ${p.skills?.databases?.join(', ')}`,
    `DevOps: ${p.skills?.devops?.join(', ')}`, '', 'EXPERIENCE:',
  ]
  for (const exp of p.experience ?? []) {
    lines.push(`${exp.role} at ${exp.company} (${exp.start}–${exp.end ?? 'Present'})`)
    for (const b of exp.bullets ?? []) lines.push(`  • ${b}`)
  }
  lines.push('', 'PROJECTS:')
  for (const proj of p.projects ?? []) {
    lines.push(`${proj.name}: ${proj.description} [${proj.tech?.join(', ')}]`)
  }
  return lines.join('\n')
}
