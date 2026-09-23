/**
 * ONE-TIME test endpoint — sends a test email with TR CV, creates application record.
 * Cron-secret only. DELETE after test is complete.
 * POST /api/cron/test-send  (x-cron-secret required)
 */
import { db } from '@/lib/db'
import { preferences, jobs, applications, cv_versions } from '@/lib/db/schema'
import { eq, desc } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { getAuthenticatedClient } from '@/lib/gmail/auth'
import { google } from 'googleapis'

export async function POST(req: NextRequest) {
  if (req.headers.get('x-cron-secret') !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const [prefs] = await db.select({
    gmail_access_token:  preferences.gmail_access_token,
    gmail_refresh_token: preferences.gmail_refresh_token,
    gmail_token_expiry:  preferences.gmail_token_expiry,
  }).from(preferences).limit(1)

  if (!prefs?.gmail_access_token || !prefs?.gmail_refresh_token) {
    return NextResponse.json({ error: 'Gmail not connected' }, { status: 400 })
  }

  const [cv] = await db.select({ pdf_data: cv_versions.pdf_data, filename: cv_versions.filename })
    .from(cv_versions).where(eq(cv_versions.variant, 'tr'))
    .orderBy(desc(cv_versions.version)).limit(1)
  if (!cv) return NextResponse.json({ error: 'No TR CV found' }, { status: 400 })

  const auth = await getAuthenticatedClient(
    prefs.gmail_access_token!,
    prefs.gmail_refresh_token!,
    prefs.gmail_token_expiry ? new Date(prefs.gmail_token_expiry) : null
  )
  const gmail = google.gmail({ version: 'v1', auth })

  const to      = 'you@example.com'
  const subject = '[JobPilot TEST] attachment + reply tracking'
  const body    = 'This is an automated system test from JobPilot.\nPlease reply to this email to verify reply tracking works.'
  const cvB64   = (cv.pdf_data as Buffer).toString('base64')
  const bound   = `boundary_${Date.now()}`

  const raw = [
    `MIME-Version: 1.0`,
    `Content-Type: multipart/mixed; boundary="${bound}"`,
    `To: ${to}`, `Subject: ${subject}`, ``,
    `--${bound}`,
    `Content-Type: text/plain; charset="UTF-8"`, ``,
    body, ``,
    `--${bound}`,
    `Content-Type: application/pdf; name="${cv.filename}"`,
    `Content-Disposition: attachment; filename="${cv.filename}"`,
    `Content-Transfer-Encoding: base64`, ``,
    cvB64, ``,
    `--${bound}--`,
  ].join('\r\n')

  const res = await gmail.users.messages.send({
    userId: 'me',
    requestBody: { raw: Buffer.from(raw).toString('base64url') },
  })

  const threadId  = res.data.threadId ?? ''
  const messageId = res.data.id ?? ''

  // Upsert test job
  await db.insert(jobs).values({
    company_name: 'JobPilot', title: '[JobPilot TEST] attachment + reply tracking',
    source: 'test', status: 'new', external_id: 'test-email-001',
    apply_url: 'https://example.com', location: 'Remote',
    remote_eligible: true, employment_type: 'full-time',
    description: 'System test — safe to delete',
  }).onConflictDoNothing()

  const [job] = await db.select({ id: jobs.id }).from(jobs)
    .where(eq(jobs.external_id, 'test-email-001')).limit(1)

  const [app] = await db.insert(applications).values({
    job_id: job.id, email_body: body, apply_email: to,
    cv_variant: 'tr', status: 'sent',
    gmail_thread_id: threadId, gmail_message_id: messageId,
    sent_at: new Date(),
  }).returning({ id: applications.id })

  return NextResponse.json({ ok: true, application_id: app.id, thread_id: threadId, message_id: messageId })
}
