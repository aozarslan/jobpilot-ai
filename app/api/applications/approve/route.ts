import { db } from '@/lib/db'
import { applications, jobs, preferences, send_queue } from '@/lib/db/schema'
import { eq, inArray, gte, desc } from 'drizzle-orm'
import { getSession } from '@/lib/auth/session'
import { NextRequest, NextResponse } from 'next/server'
import { randInt } from '@/lib/utils'
import { sql } from 'drizzle-orm'

// POST /api/applications/approve
// Body: { applicationId: string, cover_letter?: string, email_body?: string, apply_email?: string }
// Schedules the email for sending (rate-limited queue)
export async function POST(req: NextRequest) {
  const session = await getSession()
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { applicationId, cover_letter, email_body, apply_email, apply_via_ats } = await req.json()
  if (!applicationId) return NextResponse.json({ error: 'applicationId required' }, { status: 400 })

  // Load application with job
  const appRows = await db
    .select({
      id: applications.id,
      status: applications.status,
      job_id: applications.job_id,
      company_name: jobs.company_name,
    })
    .from(applications)
    .leftJoin(jobs, eq(applications.job_id, jobs.id))
    .where(eq(applications.id, applicationId))
    .limit(1)

  if (!appRows[0]) return NextResponse.json({ error: 'Application not found' }, { status: 404 })
  const app = appRows[0]

  // Check: max 1 email per company per 30 days
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
  const recentApps = await db
    .select({ id: applications.id })
    .from(applications)
    .leftJoin(jobs, eq(applications.job_id, jobs.id))
    .where(
      sql`${jobs.company_name} = ${app.company_name} AND ${applications.status} IN ('sent', 'applied_via_ats') AND ${applications.sent_at} >= ${thirtyDaysAgo}`
    )

  if (recentApps.length) {
    return NextResponse.json({ error: 'Already applied to this company in the last 30 days' }, { status: 429 })
  }

  // Check daily limit
  const todayStart = new Date()
  todayStart.setHours(0, 0, 0, 0)
  const prefsRows = await db.select({ max_emails_per_day: preferences.max_emails_per_day }).from(preferences).limit(1)
  const maxPerDay = prefsRows[0]?.max_emails_per_day ?? 20

  const sentTodayRows = await db
    .select({ id: applications.id })
    .from(applications)
    .where(sql`${applications.status} = 'sent' AND ${applications.sent_at} >= ${todayStart}`)

  if (sentTodayRows.length >= maxPerDay) {
    return NextResponse.json({ error: `Daily email limit (${maxPerDay}) reached` }, { status: 429 })
  }

  // ATS path: no email send, just mark as applied_via_ats immediately
  if (apply_via_ats) {
    const updates: Record<string, unknown> = {
      status: 'applied_via_ats',
      sent_at: new Date(),
      updated_at: new Date(),
    }
    if (cover_letter !== undefined) updates.cover_letter = cover_letter
    if (email_body !== undefined) updates.email_body = email_body
    await db.update(applications).set(updates).where(eq(applications.id, applicationId))
    if (app.job_id) {
      await db.update(jobs).set({ status: 'applied' }).where(eq(jobs.id, app.job_id))
    }
    return NextResponse.json({ ok: true, appliedViaAts: true })
  }

  // Email path: validate apply_email exists
  if (!apply_email) {
    return NextResponse.json({ error: 'apply_email required for email applications' }, { status: 400 })
  }

  // Update application with any edits + set approved
  const updates: Record<string, unknown> = { status: 'approved', updated_at: new Date() }
  if (cover_letter !== undefined) updates.cover_letter = cover_letter
  if (email_body !== undefined) updates.email_body = email_body
  if (apply_email !== undefined) updates.apply_email = apply_email

  await db.update(applications).set(updates).where(eq(applications.id, applicationId))

  // Schedule send: find the latest pending send and add 2-8 min after it
  const lastQueued = await db
    .select({ scheduled_at: send_queue.scheduled_at })
    .from(send_queue)
    .where(eq(send_queue.status, 'pending'))
    .orderBy(desc(send_queue.scheduled_at))
    .limit(1)

  const baseTime = lastQueued[0]
    ? new Date(lastQueued[0].scheduled_at).getTime()
    : Date.now()

  const delayMs = randInt(2, 8) * 60 * 1000
  const scheduledAt = new Date(baseTime + delayMs)

  await db.insert(send_queue).values({
    application_id: applicationId,
    scheduled_at: scheduledAt,
    status: 'pending',
  })

  return NextResponse.json({ ok: true, scheduledAt })
}
