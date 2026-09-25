import { db } from '@/lib/db'
import { profile, jobs, job_scores, logs, companies } from '@/lib/db/schema'
import { eq, and, or, isNull, sql, desc } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { passesPreFilter } from '@/lib/jobs/classify'
import { buildScorePrompt } from '@/lib/claude/score'
import { buildProfileText } from '@/lib/claude/profile'
import { detectAndStripCanary } from '@/lib/jobs/canary'
import { archiveIneligibleApplications } from '@/lib/jobs/archive'

// Anthropic Message Batches pricing (50% off standard Haiku)
const BATCH_INPUT_COST  = 0.50 / 1_000_000   // per token
const BATCH_OUTPUT_COST = 2.50 / 1_000_000   // per token
const TOKENS_INPUT_EST  = 1700
const TOKENS_OUTPUT_EST = 300
const COST_PER_JOB = TOKENS_INPUT_EST * BATCH_INPUT_COST + TOKENS_OUTPUT_EST * BATCH_OUTPUT_COST
const BUDGET_USD = 2.5
const MAX_JOBS   = Math.floor(BUDGET_USD / COST_PER_JOB)   // ~3,750

// POST /api/cron/batch-score
// Smart: checks for pending batch first. If none → submits new. If pending → processes if ready.
export async function POST(req: NextRequest) {
  const cronSecret = req.headers.get('x-cron-secret')
  if (cronSecret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({ error: 'AI disabled' }, { status: 503 })
  }

  const Anthropic = (await import('@anthropic-ai/sdk')).default
  const client = new Anthropic()

  // ── Check for pending batch ───────────────────────────────────────────────
  const pendingLogs = await db
    .select()
    .from(logs)
    .where(and(eq(logs.event_type, 'batch_score'), eq(logs.status, 'pending')))
    .orderBy(desc(logs.created_at))
    .limit(1)

  if (pendingLogs[0]) {
    const meta = pendingLogs[0].metadata as { batch_id: string; job_ids: string[] } | null
    const batchId = meta?.batch_id
    if (!batchId) return NextResponse.json({ error: 'Pending log missing batch_id' }, { status: 500 })

    // Check Anthropic batch status
    const batch = await client.messages.batches.retrieve(batchId)
    if (batch.processing_status !== 'ended') {
      return NextResponse.json({
        status: 'in_progress',
        batch_id: batchId,
        request_counts: batch.request_counts,
        created_at: pendingLogs[0].created_at,
      })
    }

    // ── Process completed batch ──────────────────────────────────────────────
    let scored = 0, queued = 0, failed = 0
    const skippedJobIds: string[] = []
    const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000)

    // Build company cooldown set
    const cooldownRows = await db.execute(sql`
      SELECT DISTINCT lower(j.company_name) AS company_name
      FROM applications a JOIN jobs j ON j.id = a.job_id
      WHERE a.status IN ('sent', 'applied_via_ats', 'replied', 'interview', 'review_manually')
      AND COALESCE(a.sent_at, a.created_at) >= ${ninetyDaysAgo.toISOString()}
      UNION
      SELECT DISTINCT lower(c.name) AS company_name
      FROM applications a JOIN companies c ON c.id = a.company_id
      WHERE a.status IN ('sent', 'applied_via_ats', 'replied', 'interview', 'review_manually')
      AND COALESCE(a.sent_at, a.created_at) >= ${ninetyDaysAgo.toISOString()}
    `)
    const cooldownCompanies = new Set<string>(
      (cooldownRows as unknown as { company_name: string }[]).map(r => r.company_name)
    )

    // Load EMEA companies set
    const emeaRows = await db.select({ name: companies.name }).from(companies).where(eq(companies.hires_emea, true))
    const emeaSet = new Set(emeaRows.map(r => r.name.toLowerCase()))

    // Load job data for the batch
    const jobIds = meta?.job_ids ?? []
    const jobMap = new Map<string, typeof jobs.$inferSelect>()
    if (jobIds.length) {
      const jobRows = await db.select().from(jobs).where(sql`id = ANY(${sql.raw(`ARRAY[${jobIds.map(id => `'${id}'`).join(',')}]::uuid[]`)})`)
      for (const j of jobRows) jobMap.set(j.id, j)
    }

    for await (const result of await client.messages.batches.results(batchId)) {
      const jobId = result.custom_id
      const job = jobMap.get(jobId)
      if (!job) continue

      if (result.result.type !== 'succeeded') {
        failed++
        await db.update(jobs).set({ status: 'new' }).where(eq(jobs.id, jobId))
        continue
      }

      // Company cooldown
      if (cooldownCompanies.has(job.company_name.toLowerCase())) {
        await db.update(jobs).set({ status: 'same_company_hold' }).where(eq(jobs.id, jobId))
        continue
      }

      const rawText = result.result.message.content[0].type === 'text'
        ? result.result.message.content[0].text : '{}'
      const raw = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim()

      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(raw)
      } catch {
        failed++
        await db.update(jobs).set({ status: 'new' }).where(eq(jobs.id, jobId))
        continue
      }

      const fitScore = Number(parsed.fit_score ?? 0)
      let eligible = String(parsed.eligible_from_turkey ?? 'unclear')
      const tokens = result.result.message.usage.input_tokens + result.result.message.usage.output_tokens

      if (eligible === 'unclear' && emeaSet.has(job.company_name.toLowerCase())) {
        eligible = 'likely'
      }

      await db.insert(job_scores).values({
        job_id:               jobId,
        fit_score:            fitScore,
        eligible_from_turkey: eligible,
        seniority_match:      String(parsed.seniority_match ?? 'unclear'),
        matching_skills:      Array.isArray(parsed.matching_skills) ? parsed.matching_skills as string[] : [],
        missing_skills:       Array.isArray(parsed.missing_skills)  ? parsed.missing_skills as string[]  : [],
        red_flags:            Array.isArray(parsed.red_flags)       ? parsed.red_flags as string[]       : [],
        reason:               String(parsed.reason ?? ''),
        tokens_used:          tokens,
        scored_at:            new Date(),
        scored_by:            'haiku',
      }).onConflictDoUpdate({
        target: job_scores.job_id,
        set: {
          fit_score:            fitScore,
          eligible_from_turkey: eligible,
          seniority_match:      String(parsed.seniority_match ?? 'unclear'),
          matching_skills:      Array.isArray(parsed.matching_skills) ? parsed.matching_skills as string[] : [],
          missing_skills:       Array.isArray(parsed.missing_skills)  ? parsed.missing_skills as string[]  : [],
          red_flags:            Array.isArray(parsed.red_flags)       ? parsed.red_flags as string[]       : [],
          reason:               String(parsed.reason ?? ''),
          tokens_used:          tokens,
          scored_at:            new Date(),
          scored_by:            'haiku',
        },
      })

      const shouldQueue = fitScore >= 50 && (eligible === 'yes' || eligible === 'likely')
      const newStatus   = shouldQueue ? 'queued' : 'skipped'
      await db.update(jobs).set({ status: newStatus }).where(eq(jobs.id, jobId))
      if (!shouldQueue) skippedJobIds.push(jobId)
      if (shouldQueue) queued++
      scored++
    }

    await archiveIneligibleApplications(db, skippedJobIds)

    // Mark batch log as processed
    await db.update(logs).set({
      status: 'success',
      message: `Batch processed: ${scored} scored, ${queued} queued, ${failed} failed`,
    }).where(eq(logs.id, pendingLogs[0].id))

    return NextResponse.json({ status: 'processed', batch_id: batchId, scored, queued, failed })
  }

  // ── No pending batch — submit a new one ──────────────────────────────────
  const profileRows = await db.select().from(profile).limit(1)
  if (!profileRows[0]) return NextResponse.json({ error: 'No profile' }, { status: 400 })
  const profileText = buildProfileText(profileRows[0])

  // Fetch unscored jobs that pass pre-filter
  const newJobs = await db
    .select()
    .from(jobs)
    .where(and(
      eq(jobs.status, 'new'),
      or(eq(jobs.remote_eligible, true), isNull(jobs.remote_eligible))
    ))
    .orderBy(sql`remote_eligible desc nulls last, first_seen_at desc nulls last`)
    .limit(MAX_JOBS * 4)  // over-fetch to account for pre-filter rejections

  const eligible = newJobs.filter(j => passesPreFilter({
    title: j.title,
    remote_eligible: j.remote_eligible,
    posted_at: j.posted_at,
    first_seen_at: j.first_seen_at,
    source: j.source,
  })).slice(0, MAX_JOBS)

  if (!eligible.length) {
    return NextResponse.json({ status: 'no_jobs', message: 'No eligible unscored jobs to batch' })
  }

  // Build batch requests
  const requests = eligible.map(job => {
    const canary = detectAndStripCanary(job.description ?? '')
    const safeDescription = canary.cleanText.slice(0, 4000)
    return {
      custom_id: job.id,
      params: {
        model: 'claude-haiku-4-5-20251001' as const,
        max_tokens: 600,
        messages: [{
          role: 'user' as const,
          content: buildScorePrompt(profileText, {
            title: job.title,
            company_name: job.company_name,
            location: job.location ?? '',
            description: job.description ?? '',
          }, safeDescription),
        }],
      },
    }
  })

  // Mark all jobs as 'scoring'
  const jobIds = eligible.map(j => j.id)
  await db.execute(sql`
    UPDATE jobs SET status = 'scoring'
    WHERE id = ANY(${sql.raw(`ARRAY[${jobIds.map(id => `'${id}'`).join(',')}]::uuid[]`)})
  `)

  // Submit batch to Anthropic
  const batch = await client.messages.batches.create({ requests })

  const estimatedCost = (eligible.length * COST_PER_JOB).toFixed(4)

  await db.insert(logs).values({
    event_type: 'batch_score',
    source: 'claude',
    status: 'pending',
    message: `Batch submitted: ${eligible.length} jobs, estimated $${estimatedCost}`,
    metadata: { batch_id: batch.id, job_count: eligible.length, job_ids: jobIds, estimated_cost: estimatedCost },
  })

  return NextResponse.json({
    status: 'submitted',
    batch_id: batch.id,
    job_count: eligible.length,
    estimated_cost_usd: estimatedCost,
    budget_usd: BUDGET_USD,
    message: 'Batch submitted. Call this endpoint again to check status and process results.',
  })
}
