import { db } from '@/lib/db'
import { profile, jobs, job_scores, logs, companies } from '@/lib/db/schema'
import { eq, sql, desc } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { buildScorePrompt } from '@/lib/claude/score'
import { buildProfileText } from '@/lib/claude/profile'
import { detectAndStripCanary } from '@/lib/jobs/canary'

// Sonnet pricing: $3.00/1M input, $15.00/1M output
const INPUT_COST  = 3.00 / 1_000_000
const OUTPUT_COST = 15.00 / 1_000_000
const TOP_N = 30

// POST /api/cron/sonnet-rescore
// Re-scores the top N queued jobs with Sonnet for higher quality ranking.
// Overwrites the Haiku fit_score in job_scores.
export async function POST(req: NextRequest) {
  const cronSecret = req.headers.get('x-cron-secret')
  if (cronSecret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({ error: 'AI disabled' }, { status: 503 })
  }

  const profileRows = await db.select().from(profile).limit(1)
  if (!profileRows[0]) return NextResponse.json({ error: 'No profile' }, { status: 400 })
  const profileText = buildProfileText(profileRows[0])

  // Get top N queued jobs by Haiku fit_score
  const topJobs = await db
    .select({
      id: jobs.id, title: jobs.title, company_name: jobs.company_name,
      location: jobs.location, description: jobs.description,
      haiku_score: job_scores.fit_score,
    })
    .from(jobs)
    .innerJoin(job_scores, eq(job_scores.job_id, jobs.id))
    .where(eq(jobs.status, 'queued'))
    .orderBy(desc(job_scores.fit_score))
    .limit(TOP_N)

  if (!topJobs.length) {
    return NextResponse.json({ ok: true, rescored: 0, message: 'No queued jobs to re-score' })
  }

  // Load EMEA companies set
  const emeaRows = await db.select({ name: companies.name }).from(companies).where(eq(companies.hires_emea, true))
  const emeaSet = new Set(emeaRows.map(r => r.name.toLowerCase()))

  const Anthropic = (await import('@anthropic-ai/sdk')).default
  const client = new Anthropic()

  let rescored = 0
  let totalTokens = 0
  const results: Array<{
    company: string; title: string; haiku: number | null; sonnet: number; eligible: string; reason: string
  }> = []

  for (const job of topJobs) {
    const canary = detectAndStripCanary(job.description ?? '')
    const safeDescription = canary.cleanText.slice(0, 4000)

    const message = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 600,
      messages: [{
        role: 'user',
        content: buildScorePrompt(profileText, {
          title: job.title,
          company_name: job.company_name,
          location: job.location ?? '',
          description: job.description ?? '',
        }, safeDescription),
      }],
    })

    totalTokens += message.usage.input_tokens + message.usage.output_tokens

    const rawText = message.content[0].type === 'text' ? message.content[0].text : '{}'
    const raw = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim()

    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(raw)
    } catch {
      continue
    }

    const newScore = Number(parsed.fit_score ?? 0)
    let eligible = String(parsed.eligible_from_turkey ?? 'unclear')
    const tokens = message.usage.input_tokens + message.usage.output_tokens

    if (eligible === 'unclear' && emeaSet.has(job.company_name.toLowerCase())) {
      eligible = 'likely'
    }

    await db.update(job_scores).set({
      fit_score:            newScore,
      eligible_from_turkey: eligible,
      seniority_match:      String(parsed.seniority_match ?? 'unclear'),
      matching_skills:      Array.isArray(parsed.matching_skills) ? parsed.matching_skills as string[] : [],
      missing_skills:       Array.isArray(parsed.missing_skills)  ? parsed.missing_skills as string[]  : [],
      red_flags:            Array.isArray(parsed.red_flags)       ? parsed.red_flags as string[]       : [],
      reason:               String(parsed.reason ?? ''),
      tokens_used:          tokens,
      scored_at:            new Date(),
      scored_by:            'sonnet',
    }).where(eq(job_scores.job_id, job.id))

    // Re-evaluate queue status with Sonnet score
    const shouldQueue = newScore >= 60 && (eligible === 'yes' || eligible === 'likely')
    if (!shouldQueue) {
      await db.update(jobs).set({ status: 'skipped' }).where(eq(jobs.id, job.id))
    }

    results.push({
      company: job.company_name, title: job.title,
      haiku: job.haiku_score, sonnet: newScore, eligible, reason: String(parsed.reason ?? ''),
    })
    rescored++
  }

  const estimatedCost = (totalTokens * 0.85 * INPUT_COST + totalTokens * 0.15 * OUTPUT_COST).toFixed(4)

  await db.insert(logs).values({
    event_type: 'sonnet_rescore', source: 'claude', status: 'success',
    message: `Sonnet re-scored top ${rescored} jobs. ~$${estimatedCost}`,
    tokens_used: totalTokens,
    metadata: { rescored, estimatedCost },
  })

  return NextResponse.json({ ok: true, rescored, estimatedCost, results })
}
