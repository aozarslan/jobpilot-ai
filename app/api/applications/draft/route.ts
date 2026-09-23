import { db } from '@/lib/db'
import { applications, companies, jobs, profile, logs } from '@/lib/db/schema'
import { eq } from 'drizzle-orm'
import { getSession } from '@/lib/auth/session'
import { NextRequest, NextResponse } from 'next/server'
import { draftApplication, AiDisabledError, CanaryLeakError } from '@/lib/claude/draft'
import { detectAndStripCanary } from '@/lib/jobs/canary'

// POST /api/applications/draft
// Body: { jobId: string }
export async function POST(req: NextRequest) {
  const session = await getSession()
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { jobId } = await req.json()
  if (!jobId) return NextResponse.json({ error: 'jobId required' }, { status: 400 })

  // Check for existing draft
  const existing = await db.select({ id: applications.id }).from(applications).where(eq(applications.job_id, jobId)).limit(1)
  if (existing[0]) return NextResponse.json({ error: 'Application already drafted', applicationId: existing[0].id }, { status: 409 })

  // Load job + company
  const jobRows = await db
    .select({ job: jobs, is_turkish: companies.is_turkish })
    .from(jobs)
    .leftJoin(companies, eq(jobs.company_id, companies.id))
    .where(eq(jobs.id, jobId))
    .limit(1)
  if (!jobRows[0]) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  const { job, is_turkish: companyIsTurkish } = jobRows[0]

  // Load profile
  const profileRows = await db.select().from(profile).limit(1)
  if (!profileRows[0]) return NextResponse.json({ error: 'Profile not configured' }, { status: 400 })

  const profileText = buildProfileText(profileRows[0])

  // Try to find apply email from job description
  const emailMatch = job.description?.match(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g)
  const careerEmail = emailMatch?.find((e: string) => /recruit|career|hr|job|talent|hiring|apply/i.test(e)) ?? emailMatch?.[0] ?? null

  // Determine CV variant: Turkish companies or Turkish-language postings → 'tr', else 'global'
  const trPattern = /\b(ve|bir|ile|için|olan|bu|olarak|ancak|veya|ise|gibi)\b/gi
  const trMatches = (job.description?.match(trPattern) ?? []).length
  const isTurkishPosting = trMatches > 15
  const cvVariant = companyIsTurkish || isTurkishPosting ? 'tr' : 'global'

  // Check AI availability
  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({ error: 'AI disabled: add ANTHROPIC_API_KEY to enable drafting' }, { status: 503 })
  }

  // Canary detection — flag job before drafting
  const canaryCheck = detectAndStripCanary(job.description ?? '')
  if (canaryCheck.hasCanary) {
    await db.update(jobs).set({ ai_canary: true, canary_snippet: canaryCheck.snippet }).where(eq(jobs.id, jobId))
  }

  // Generate draft
  let draft
  try {
    draft = await draftApplication(profileText, {
      ...job,
      location:    job.location    ?? '',
      description: job.description ?? '',
    }, canaryCheck.snippet)
  } catch (err) {
    if (err instanceof CanaryLeakError) {
      return NextResponse.json({
        error: err.message,
        ai_canary: true,
        canary_snippet: canaryCheck.snippet,
      }, { status: 422 })
    }
    throw err
  }

  // Save application
  const inserted = await db.insert(applications).values({
    job_id:             jobId,
    cover_letter:       draft.cover_letter,
    email_body:         draft.email_body,
    cv_highlights:      draft.cv_highlights,
    cv_variant:         cvVariant,
    apply_email:        careerEmail,
    apply_email_source: careerEmail ? 'careers_page' : null,
    status:             'draft',
  }).returning({ id: applications.id })

  if (!inserted[0]) return NextResponse.json({ error: 'Failed to save application' }, { status: 500 })

  // Log token usage
  await db.insert(logs).values({
    event_type:  'draft',
    source:      'claude',
    status:      'success',
    message:     `Drafted application for ${job.title} at ${job.company_name}${canaryCheck.hasCanary ? ' [CANARY FLAGGED]' : ''}`,
    tokens_used: draft.tokens_used,
  })

  return NextResponse.json({
    ok: true,
    applicationId: inserted[0].id,
    draft,
    ai_canary: canaryCheck.hasCanary,
    canary_snippet: canaryCheck.snippet,
  })
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildProfileText(profile: any): string {
  const lines = [
    `Name: ${profile.full_name}`,
    `Email: ${profile.email}`,
    `Phone: ${profile.phone}`,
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
    lines.push(`${exp.role} at ${exp.company} (${exp.start}–${exp.end ?? 'Present'})`)
    for (const b of exp.bullets ?? []) lines.push(`  • ${b}`)
  }
  lines.push('', 'PROJECTS:')
  for (const proj of profile.projects ?? []) {
    lines.push(`${proj.name}: ${proj.description} [${proj.tech?.join(', ')}]`)
  }
  return lines.join('\n')
}
