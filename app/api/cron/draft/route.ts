import { db } from '@/lib/db'
import { applications, companies, jobs, profile, logs } from '@/lib/db/schema'
import { eq, and, inArray, ne } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { draftApplication, CanaryLeakError } from '@/lib/claude/draft'
import { detectAndStripCanary } from '@/lib/jobs/canary'
import { buildProfileText } from '@/lib/claude/profile'

// POST /api/cron/draft — generate drafts for given job IDs (cron-secret required)
// Body: { jobIds: string[] }
export async function POST(req: NextRequest) {
  if (req.headers.get('x-cron-secret') !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { jobIds } = await req.json()
  if (!Array.isArray(jobIds) || !jobIds.length) {
    return NextResponse.json({ error: 'jobIds[] required' }, { status: 400 })
  }

  const profileRows = await db.select().from(profile).limit(1)
  if (!profileRows[0]) return NextResponse.json({ error: 'No profile' }, { status: 400 })
  const profileText = buildProfileText(profileRows[0])

  // Track companies we've already drafted in this batch to enforce one-per-company
  const draftedCompanies = new Set<string>()

  // Also load companies that already have a live draft/sent/applied application
  const existingApps = await db
    .select({ company_name: jobs.company_name })
    .from(applications)
    .innerJoin(jobs, eq(applications.job_id, jobs.id))
    .where(inArray(applications.status, ['draft', 'review_manually', 'sent', 'applied', 'replied']))
  for (const a of existingApps) draftedCompanies.add(a.company_name.toLowerCase())

  const results = []
  let totalTokens = 0

  for (const jobId of jobIds) {
    const existing = await db.select({ id: applications.id }).from(applications).where(eq(applications.job_id, jobId)).limit(1)
    if (existing[0]) {
      results.push({ jobId, skipped: 'already_drafted', applicationId: existing[0].id })
      continue
    }

    const jobRows = await db
      .select({ job: jobs, is_turkish: companies.is_turkish })
      .from(jobs).leftJoin(companies, eq(jobs.company_id, companies.id))
      .where(eq(jobs.id, jobId)).limit(1)
    if (!jobRows[0]) { results.push({ jobId, error: 'not_found' }); continue }
    const { job, is_turkish: companyIsTurkish } = jobRows[0]

    // One application per company: hold lower-scored jobs if company already has one
    const companyKey = job.company_name.toLowerCase()
    if (draftedCompanies.has(companyKey)) {
      await db.update(jobs).set({ status: 'same_company_hold' }).where(eq(jobs.id, jobId))
      results.push({ jobId, skipped: 'same_company_hold', company: job.company_name })
      continue
    }

    const emailMatch = job.description?.match(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g)
    const careerEmail = emailMatch?.find((e: string) => /recruit|career|hr|job|talent|hiring|apply/i.test(e)) ?? emailMatch?.[0] ?? null

    const trPattern = /\b(ve|bir|ile|için|olan|bu|olarak|ancak|veya|ise|gibi)\b/gi
    const trMatches = (job.description?.match(trPattern) ?? []).length
    const cvVariant = companyIsTurkish || trMatches > 15 ? 'tr' : 'global'

    // Pre-detect canary so we can pass the snippet to draftApplication
    const canaryCheck = detectAndStripCanary(job.description ?? '')
    if (canaryCheck.hasCanary) {
      await db.update(jobs).set({ ai_canary: true, canary_snippet: canaryCheck.snippet }).where(eq(jobs.id, jobId))
    }

    try {
      const draft = await draftApplication(profileText, {
        ...job,
        location: job.location ?? '',
        description: job.description ?? '',
      }, canaryCheck.snippet)
      totalTokens += draft.tokens_used

      const inserted = await db.insert(applications).values({
        job_id: jobId,
        cover_letter: draft.cover_letter,
        email_body: draft.email_body,
        cv_highlights: draft.cv_highlights,
        cv_variant: cvVariant,
        apply_email: careerEmail,
        apply_email_source: careerEmail ? 'careers_page' : null,
        // Canary jobs need manual review before sending; never auto-queue them
        status: canaryCheck.hasCanary ? 'review_manually' : 'draft',
      }).returning({ id: applications.id })

      await db.insert(logs).values({
        event_type: 'draft', source: 'claude', status: 'success',
        message: `Drafted for ${job.title} at ${job.company_name}${canaryCheck.hasCanary ? ' [CANARY FLAGGED]' : ''}`,
        tokens_used: draft.tokens_used,
      })

      draftedCompanies.add(companyKey)
      results.push({
        jobId,
        applicationId: inserted[0].id,
        company: job.company_name,
        title: job.title,
        cv_variant: cvVariant,
        apply_email: careerEmail,
        cover_letter: draft.cover_letter,
        email_body: draft.email_body,
        cv_highlights: draft.cv_highlights,
        tokens: draft.tokens_used,
        ai_canary: canaryCheck.hasCanary,
        canary_snippet: canaryCheck.snippet,
      })
    } catch (err) {
      if (err instanceof CanaryLeakError) {
        results.push({ jobId, error: err.message, ai_canary: true })
      } else {
        results.push({ jobId, error: (err as Error).message })
      }
    }
  }

  const approxCost = (totalTokens * 0.85 * (1.50 / 1e6) + totalTokens * 0.15 * (7.50 / 1e6)).toFixed(4)
  return NextResponse.json({ ok: true, totalTokens, approxCostUsd: approxCost, results })
}

