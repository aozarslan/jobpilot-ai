import { db } from '@/lib/db'
import { companies, jobs, job_scores } from '@/lib/db/schema'
import { eq, and, sql } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { classifyRemoteEligibility } from '@/lib/jobs/classify'

// POST /api/cron/scan-company-emea
// Scans active ATS boards for EMEA-eligible job postings.
// Updates companies.hires_emea and hires_emea_evidence.
// Then re-evaluates skipped jobs from EMEA-confirmed companies.
export async function POST(req: NextRequest) {
  const cronSecret = req.headers.get('x-cron-secret')
  if (cronSecret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // Load all active companies with known ATS boards (skip TeamTailor — requires API key)
  const activeCompanies = await db
    .select({
      id: companies.id,
      name: companies.name,
      ats_type: companies.ats_type,
      ats_board_token: companies.ats_board_token,
    })
    .from(companies)
    .where(
      and(
        eq(companies.is_active, true),
        sql`${companies.ats_board_token} IS NOT NULL`,
        sql`${companies.ats_type} NOT IN ('teamtailor', 'email', 'careers_page', 'none')`
      )
    )

  let updated = 0
  let unchanged = 0

  // Process in batches of 8
  const BATCH_SIZE = 8
  for (let i = 0; i < activeCompanies.length; i += BATCH_SIZE) {
    const batch = activeCompanies.slice(i, i + BATCH_SIZE)

    const batchResults = await Promise.all(
      batch.map(async (company) => {
        const result = await scanCompanyBoard(company.ats_type, company.ats_board_token!)
        return { company, result }
      })
    )

    for (const { company, result } of batchResults) {
      const { hires, evidence } = result
      await db
        .update(companies)
        .set({ hires_emea: hires, hires_emea_evidence: evidence })
        .where(eq(companies.id, company.id))
      if (hires) updated++
      else unchanged++
    }

    // 200ms delay between batches
    if (i + BATCH_SIZE < activeCompanies.length) {
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }

  // ── Re-evaluation pass ────────────────────────────────────────────────────
  // Find skipped jobs with eligible_from_turkey='unclear', fit_score>=60,
  // whose company now has hires_emea=true
  const rescuedRows = await db.execute(sql`
    SELECT j.id AS job_id, j.title, j.company_name, js.fit_score
    FROM jobs j
    JOIN job_scores js ON js.job_id = j.id
    JOIN companies c ON lower(c.name) = lower(j.company_name)
    WHERE j.status = 'skipped'
      AND js.eligible_from_turkey = 'unclear'
      AND js.fit_score >= 60
      AND c.hires_emea = true
  `)

  const rescued = rescuedRows as unknown as Array<{
    job_id: string
    title: string
    company_name: string
    fit_score: number
  }>

  const rescuedJobs: Array<{ company: string; title: string; score: number }> = []

  for (const row of rescued) {
    // Update job status to queued
    await db
      .update(jobs)
      .set({ status: 'queued' })
      .where(eq(jobs.id, row.job_id))

    // Update eligible_from_turkey to 'likely'
    await db
      .update(job_scores)
      .set({ eligible_from_turkey: 'likely' })
      .where(eq(job_scores.job_id, row.job_id))

    rescuedJobs.push({ company: row.company_name, title: row.title, score: row.fit_score })
  }

  return NextResponse.json({
    ok: true,
    updated,
    unchanged,
    reevaluated: rescued.length,
    rescuedJobs,
  })
}

// ── ATS-specific fetchers ──────────────────────────────────────────────────

async function scanCompanyBoard(
  atsType: string,
  token: string
): Promise<{ hires: boolean; evidence: string | null }> {
  try {
    switch (atsType) {
      case 'greenhouse':
        return await scanGreenhouse(token)
      case 'lever':
        return await scanLever(token)
      case 'ashby':
        return await scanAshby(token)
      case 'workable':
        return await scanWorkable(token)
      case 'smartrecruiters':
        return await scanSmartRecruiters(token)
      case 'recruitee':
        return await scanRecruitee(token)
      default:
        return { hires: false, evidence: null }
    }
  } catch {
    return { hires: false, evidence: null }
  }
}

async function scanGreenhouse(token: string): Promise<{ hires: boolean; evidence: string | null }> {
  try {
    const res = await fetch(`https://boards-api.greenhouse.io/v1/boards/${token}/jobs`, {
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return { hires: false, evidence: null }
    const data = (await res.json()) as { jobs: Array<{ id: unknown; title: string; location: { name: string } }> }
    for (const job of data.jobs ?? []) {
      const locationName = job.location?.name ?? ''
      if (classifyRemoteEligibility(locationName, 'greenhouse') === true) {
        return { hires: true, evidence: `${job.title} (${locationName})` }
      }
    }
    return { hires: false, evidence: null }
  } catch {
    return { hires: false, evidence: null }
  }
}

async function scanLever(token: string): Promise<{ hires: boolean; evidence: string | null }> {
  try {
    const res = await fetch(`https://api.lever.co/v0/postings/${token}?state=published`, {
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return { hires: false, evidence: null }
    const data = (await res.json()) as Array<{ id: unknown; text: string; categories: { location?: string } }>
    for (const job of data ?? []) {
      const locationName = job.categories?.location ?? ''
      if (classifyRemoteEligibility(locationName, 'lever') === true) {
        return { hires: true, evidence: `${job.text} (${locationName})` }
      }
    }
    return { hires: false, evidence: null }
  } catch {
    return { hires: false, evidence: null }
  }
}

async function scanAshby(token: string): Promise<{ hires: boolean; evidence: string | null }> {
  try {
    const res = await fetch(`https://api.ashbyhq.com/posting-api/job-board/${token}`, {
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return { hires: false, evidence: null }
    const data = (await res.json()) as {
      jobPostings: Array<{
        id: unknown
        title: string
        jobLocation: { locationStrings: string[] }
      }>
    }
    for (const job of data.jobPostings ?? []) {
      const locationStrings = job.jobLocation?.locationStrings ?? []
      for (const loc of locationStrings) {
        if (classifyRemoteEligibility(loc, 'ashby') === true) {
          return { hires: true, evidence: `${job.title} (${loc})` }
        }
      }
    }
    return { hires: false, evidence: null }
  } catch {
    return { hires: false, evidence: null }
  }
}

async function scanWorkable(token: string): Promise<{ hires: boolean; evidence: string | null }> {
  try {
    const res = await fetch(
      `https://apply.workable.com/api/v3/accounts/${token}/jobs?state=published`,
      { signal: AbortSignal.timeout(10_000) }
    )
    if (!res.ok) return { hires: false, evidence: null }
    const data = (await res.json()) as {
      results: Array<{
        shortcode: unknown
        title: string
        location: { country?: string; city?: string; region?: string; telecommuting?: boolean }
      }>
    }
    for (const job of data.results ?? []) {
      const loc = job.location
      const locationText = loc?.telecommuting
        ? 'Remote'
        : `${loc?.city ?? ''}, ${loc?.country ?? ''}`.replace(/^,\s*|,\s*$/, '').trim()
      if (classifyRemoteEligibility(locationText, 'workable') === true) {
        return { hires: true, evidence: `${job.title} (${locationText})` }
      }
    }
    return { hires: false, evidence: null }
  } catch {
    return { hires: false, evidence: null }
  }
}

async function scanSmartRecruiters(token: string): Promise<{ hires: boolean; evidence: string | null }> {
  try {
    const res = await fetch(
      `https://api.smartrecruiters.com/v1/companies/${token}/postings`,
      { signal: AbortSignal.timeout(10_000) }
    )
    if (!res.ok) return { hires: false, evidence: null }
    const data = (await res.json()) as {
      content: Array<{
        id: unknown
        name: string
        location: { country?: string; city?: string; remote?: boolean }
      }>
    }
    for (const job of data.content ?? []) {
      const loc = job.location
      const locationText = loc?.remote
        ? 'Remote'
        : `${loc?.city ?? ''}, ${loc?.country ?? ''}`.replace(/^,\s*|,\s*$/, '').trim()
      if (classifyRemoteEligibility(locationText, 'smartrecruiters') === true) {
        return { hires: true, evidence: `${job.name} (${locationText})` }
      }
    }
    return { hires: false, evidence: null }
  } catch {
    return { hires: false, evidence: null }
  }
}

async function scanRecruitee(token: string): Promise<{ hires: boolean; evidence: string | null }> {
  try {
    const res = await fetch(
      `https://app.recruitee.com/api/c/${token}/positions?scope=published`,
      { signal: AbortSignal.timeout(10_000) }
    )
    if (!res.ok) return { hires: false, evidence: null }
    const data = (await res.json()) as {
      positions: Array<{ id: unknown; title: string; city?: string; country_code?: string }>
    }
    for (const job of data.positions ?? []) {
      const locationText = `${job.city ?? ''}, ${job.country_code ?? ''}`.replace(/^,\s*|,\s*$/, '').trim()
      if (classifyRemoteEligibility(locationText, 'recruitee') === true) {
        return { hires: true, evidence: `${job.title} (${locationText})` }
      }
    }
    return { hires: false, evidence: null }
  } catch {
    return { hires: false, evidence: null }
  }
}
