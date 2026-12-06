import { db } from '@/lib/db'
import { applications, companies, jobs } from '@/lib/db/schema'
import { eq, and, ilike } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { cronSecretValid } from '@/lib/auth/cron-secret'

// POST /api/apply/mark-applied
// Body: { jobId, formData, screenshotFilename? }
//    OR { company_name, title, formData, screenshotFilename? }  (lookup by name when jobId unknown)
export async function POST(req: NextRequest) {
  if (!cronSecretValid(req.headers.get('x-cron-secret'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const body = await req.json() as {
    jobId?: string
    company_name?: string
    title?: string
    formData?: Record<string, string>
    screenshotFilename?: string
  }

  const { jobId, company_name, title: jobTitle, formData, screenshotFilename } = body

  if (!jobId && !(company_name && jobTitle)) {
    return NextResponse.json({ error: 'jobId or (company_name + title) required' }, { status: 400 })
  }

  // Load job + company
  const jobRows = await db
    .select({
      job: jobs,
      is_turkish: companies.is_turkish,
      company_id: companies.id,
    })
    .from(jobs)
    .leftJoin(companies, eq(jobs.company_id, companies.id))
    .where(
      jobId
        ? eq(jobs.id, jobId)
        : and(ilike(jobs.company_name, `%${company_name}%`), ilike(jobs.title, `%${jobTitle}%`))
    )
    .limit(1)

  if (!jobRows[0]) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  const { job, is_turkish, company_id } = jobRows[0]

  // Determine CV variant
  const trPattern = /\b(ve|bir|ile|için|olan|bu|olarak|ancak|veya|ise|gibi)\b/gi
  const trMatches = (job.description?.match(trPattern) ?? []).length
  const isTurkishPosting = trMatches > 15
  const cvVariant: 'global' | 'tr' = (is_turkish || isTurkishPosting) ? 'tr' : 'global'

  const now = new Date()

  // Check for existing application
  const existing = await db
    .select({ id: applications.id })
    .from(applications)
    .where(eq(applications.job_id, job.id))
    .limit(1)

  let applicationId: string

  if (existing[0]) {
    // Update existing
    await db
      .update(applications)
      .set({
        status: 'applied_via_ats',
        sent_at: now,
        ats_form_data: formData ?? {},
        cv_variant: cvVariant,
        updated_at: now,
      })
      .where(eq(applications.id, existing[0].id))
    applicationId = existing[0].id
  } else {
    // Insert new
    const inserted = await db
      .insert(applications)
      .values({
        job_id: job.id,
        status: 'applied_via_ats',
        sent_at: now,
        ats_form_data: formData ?? {},
        cv_variant: cvVariant,
        source: 'job',
        company_id: company_id ?? job.company_id,
        updated_at: now,
      })
      .returning({ id: applications.id })
    if (!inserted[0]) return NextResponse.json({ error: 'Failed to save application' }, { status: 500 })
    applicationId = inserted[0].id
  }

  // Update job status
  await db.update(jobs).set({ status: 'applied' }).where(eq(jobs.id, job.id))

  return NextResponse.json({
    ok: true,
    applicationId,
    jobId: job.id,
    found: `${job.company_name} — ${job.title}`,
  })
}
