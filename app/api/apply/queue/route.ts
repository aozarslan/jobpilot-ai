import { db } from '@/lib/db'
import { applications, companies, jobs, job_scores, profile } from '@/lib/db/schema'
import { eq, inArray, desc, and, notInArray, sql, gte } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { cronSecretValid } from '@/lib/auth/cron-secret'

// GET /api/apply/queue
// Returns top 10 eligible queued jobs (one per company, score DESC, score >= 50)
// Excludes companies with applications in the last 90 days.
export async function GET(req: NextRequest) {
  if (!cronSecretValid(req.headers.get('x-cron-secret'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // Load profile for response
  const profileRows = await db.select().from(profile).limit(1)
  const p = profileRows[0]

  const answerBank = (p?.answer_bank ?? {}) as Record<string, string>

  // Build profile shape for local script
  const fullName: string = p?.full_name ?? ''
  const nameParts = fullName.split(' ')
  const firstName = nameParts[0] ?? ''
  const lastName = nameParts.slice(1).join(' ') ?? ''

  const profileData = {
    full_name: fullName,
    first_name: firstName,
    last_name: lastName,
    email: p?.email ?? '',
    phone: p?.phone ?? '',
    location: p?.location ?? '',
    linkedin_url: p?.linkedin_url ?? '',
    github_url: p?.github_url ?? '',
    answer_bank: answerBank,
  }

  // Find companies with recent applications (last 90 days)
  const ninetyDaysAgo = new Date()
  ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90)

  const recentlyAppliedRows = await db.execute(sql`
    SELECT DISTINCT a.company_id
    FROM applications a
    JOIN jobs j ON j.id = a.job_id
    WHERE a.status IN ('sent', 'applied_via_ats', 'replied', 'interview', 'review_manually')
    AND COALESCE(a.sent_at, a.created_at) >= ${ninetyDaysAgo.toISOString()}
    AND a.company_id IS NOT NULL
  `)
  const recentlyAppliedApps = recentlyAppliedRows as unknown as { company_id: string }[]

  const excludedCompanyIds = recentlyAppliedApps
    .map(a => a.company_id)
    .filter((id): id is string => id !== null)

  // Base query: scored jobs with eligible status
  const baseQuery = db
    .select({
      id: jobs.id,
      company_name: jobs.company_name,
      title: jobs.title,
      location: jobs.location,
      direct_apply_url: jobs.direct_apply_url,
      apply_url: jobs.apply_url,
      source: jobs.source,
      description: jobs.description,
      ai_canary: jobs.ai_canary,
      canary_snippet: jobs.canary_snippet,
      company_id: jobs.company_id,
      is_turkish: companies.is_turkish,
      hires_emea_evidence: companies.hires_emea_evidence,
      fit_score: job_scores.fit_score,
      eligible_from_turkey: job_scores.eligible_from_turkey,
      cover_letter: applications.cover_letter,
      email_body: applications.email_body,
    })
    .from(jobs)
    .innerJoin(job_scores, eq(jobs.id, job_scores.job_id))
    .leftJoin(companies, eq(jobs.company_id, companies.id))
    .leftJoin(applications, eq(jobs.id, applications.job_id))
    .where(
      and(
        gte(job_scores.fit_score, 50),
        inArray(job_scores.eligible_from_turkey, ['yes', 'likely']),
        inArray(jobs.status, ['queued']),
        excludedCompanyIds.length > 0
          ? notInArray(jobs.company_id, excludedCompanyIds)
          : sql`true`
      )
    )
    .orderBy(desc(job_scores.fit_score))
    .limit(50)

  const rows = await baseQuery

  // Deduplicate: one job per company (highest score already ordered first)
  const seenCompanies = new Set<string>()
  const queueJobs = []

  for (const row of rows) {
    const companyKey = row.company_id ?? row.company_name
    if (seenCompanies.has(companyKey)) continue
    seenCompanies.add(companyKey)

    // Determine CV variant
    const trPattern = /\b(ve|bir|ile|için|olan|bu|olarak|ancak|veya|ise|gibi)\b/gi
    const trMatches = (row.description?.match(trPattern) ?? []).length
    const isTurkishPosting = trMatches > 15
    const cvVariant: 'global' | 'tr' = (row.is_turkish || isTurkishPosting) ? 'tr' : 'global'

    queueJobs.push({
      id: row.id,
      company_name: row.company_name,
      title: row.title,
      location: row.location,
      direct_apply_url: row.direct_apply_url,
      apply_url: row.apply_url,
      source: row.source,
      cv_variant: cvVariant,
      ai_canary: row.ai_canary,
      canary_snippet: row.canary_snippet,
      fit_score: row.fit_score,
      eligible_from_turkey: row.eligible_from_turkey,
      hires_emea_evidence: row.hires_emea_evidence,
      draft_cover_letter: row.cover_letter ?? null,
      draft_email_body: row.email_body ?? null,
    })

    if (queueJobs.length >= 10) break
  }

  return NextResponse.json({ jobs: queueJobs, profile: profileData })
}
