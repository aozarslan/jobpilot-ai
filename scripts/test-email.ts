/**
 * Sends one test email to you@example.com with the TR CV.
 * Creates an application record so reply-poll can track the thread.
 * Run: railway run npx tsx scripts/test-email.ts
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { preferences, jobs, applications, cv_versions } from '../lib/db/schema'
import { eq, desc } from 'drizzle-orm'
import { getAuthenticatedClient } from '../lib/gmail/auth'
import { google } from 'googleapis'

const client = postgres(process.env.DATABASE_URL!, { max: 1 })
const db = drizzle(client)

async function main() {
  const [prefs] = await db.select({
    gmail_access_token:  preferences.gmail_access_token,
    gmail_refresh_token: preferences.gmail_refresh_token,
    gmail_token_expiry:  preferences.gmail_token_expiry,
  }).from(preferences).limit(1)

  if (!prefs?.gmail_access_token || !prefs?.gmail_refresh_token) {
    throw new Error('Gmail not connected')
  }

  const [cv] = await db.select({ pdf_data: cv_versions.pdf_data, filename: cv_versions.filename })
    .from(cv_versions).where(eq(cv_versions.variant, 'tr'))
    .orderBy(desc(cv_versions.version)).limit(1)
  if (!cv) throw new Error('No TR CV found')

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
    `To: ${to}`,
    `Subject: ${subject}`,
    ``,
    `--${bound}`,
    `Content-Type: text/plain; charset="UTF-8"`,
    ``,
    body,
    ``,
    `--${bound}`,
    `Content-Type: application/pdf; name="${cv.filename}"`,
    `Content-Disposition: attachment; filename="${cv.filename}"`,
    `Content-Transfer-Encoding: base64`,
    ``,
    cvB64,
    ``,
    `--${bound}--`,
  ].join('\r\n')

  const res = await gmail.users.messages.send({
    userId: 'me',
    requestBody: { raw: Buffer.from(raw).toString('base64url') },
  })

  const threadId  = res.data.threadId ?? ''
  const messageId = res.data.id ?? ''
  console.log(`Sent! threadId=${threadId} messageId=${messageId}`)

  const [job] = await db.insert(jobs).values({
    company_name:    'JobPilot',
    title:           '[JobPilot TEST] attachment + reply tracking',
    source:          'test',
    status:          'new',
    external_id:     'test-email-001',
    apply_url:       'https://example.com',
    location:        'Remote',
    remote_eligible: true,
    employment_type: 'full-time',
    description:     'System test — safe to delete',
  }).onConflictDoNothing().returning({ id: jobs.id })

  const jobId = job?.id ?? (await db.select({ id: jobs.id }).from(jobs)
    .where(eq(jobs.external_id, 'test-email-001')).limit(1))[0]?.id

  const [app] = await db.insert(applications).values({
    job_id:           jobId!,
    email_body:       body,
    apply_email:      to,
    cv_variant:       'tr',
    status:           'sent',
    gmail_thread_id:  threadId,
    gmail_message_id: messageId,
    sent_at:          new Date(),
  }).returning({ id: applications.id })

  console.log(`Application: id=${app.id}`)
  console.log(`Now reply to the email, then run the poll.`)
  await client.end()
}

main().catch(err => { console.error(err?.cause?.message ?? err.message ?? err); process.exit(1) })
