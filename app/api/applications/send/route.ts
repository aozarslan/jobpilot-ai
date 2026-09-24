import { db } from '@/lib/db'
import { applications, companies, jobs, send_queue, logs } from '@/lib/db/schema'
import { eq, lte, asc } from 'drizzle-orm'
import { getSession } from '@/lib/auth/session'
import { NextRequest, NextResponse } from 'next/server'
import { sendEmail } from '@/lib/gmail/send'
import { loadGmailPrefs, getReadyGmailClient, GmailDisconnectedError } from '@/lib/gmail/tokens'

// POST /api/applications/send
// Processes the send queue — called by cron or manually
export async function POST(req: NextRequest) {
  const cronSecret = req.headers.get('x-cron-secret')
  if (cronSecret !== process.env.CRON_SECRET) {
    const session = await getSession()
    if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const now = new Date()

  // Load and refresh Gmail credentials
  const creds = await loadGmailPrefs()
  if (!creds) {
    await db.insert(logs).values({
      event_type: 'send', source: 'gmail', status: 'skipped',
      message: 'Gmail not connected — skipping send queue',
    })
    return NextResponse.json({ ok: true, sent: 0, skipped: true, reason: 'no_token' })
  }

  let auth
  try {
    auth = await getReadyGmailClient(creds)
  } catch (err) {
    if (err instanceof GmailDisconnectedError) {
      await db.insert(logs).values({
        event_type: 'send', source: 'gmail', status: 'skipped',
        message: `Gmail token revoked — reconnect required: ${err.message}`,
      })
      return NextResponse.json({ ok: true, sent: 0, skipped: true, reason: 'token_revoked' })
    }
    throw err
  }

  // Get due queue items
  const dueQueueItems = await db
    .select({
      queue_id:         send_queue.id,
      app_id:           applications.id,
      email_body:       applications.email_body,
      apply_email:      applications.apply_email,
      cv_variant:       applications.cv_variant,
      source:           applications.source,
      job_title:        jobs.title,
      job_company:      jobs.company_name,
      spec_company:     companies.name,
    })
    .from(send_queue)
    .leftJoin(applications, eq(send_queue.application_id, applications.id))
    .leftJoin(jobs, eq(applications.job_id, jobs.id))
    .leftJoin(companies, eq(applications.company_id, companies.id))
    .where(lte(send_queue.scheduled_at, now))
    .orderBy(asc(send_queue.scheduled_at))
    .limit(1)

  if (!dueQueueItems.length) return NextResponse.json({ ok: true, sent: 0 })

  let sent = 0
  const errors: string[] = []

  for (const item of dueQueueItems) {
    if (!item.app_id) continue

    if (!item.apply_email) {
      await db.update(send_queue).set({ status: 'failed', error: 'No apply_email set', sent_at: now }).where(eq(send_queue.id, item.queue_id))
      await db.update(applications).set({ status: 'applied_via_ats' }).where(eq(applications.id, item.app_id))
      continue
    }

    try {
      const isSpeculative = item.source === 'speculative'
      const subject = isSpeculative
        ? `Yazılım Mühendisi Başvurusu – Ali Özarslan`
        : `Application – ${item.job_title}`
      const logTarget = isSpeculative
        ? `${item.spec_company} (speculative)`
        : `${item.job_title} at ${item.job_company}`

      const { threadId, messageId } = await sendEmail({
        to: item.apply_email,
        subject,
        body: item.email_body ?? '',
        auth,
        cvVariant: (item.cv_variant as 'tr' | 'global') ?? 'global',
      })

      await db.update(send_queue).set({ status: 'sent', sent_at: now }).where(eq(send_queue.id, item.queue_id))
      await db.update(applications).set({
        status:           'sent',
        gmail_thread_id:  threadId,
        gmail_message_id: messageId,
        sent_at:          now,
        updated_at:       now,
      }).where(eq(applications.id, item.app_id))

      // Update company's speculative_last_sent_at
      if (isSpeculative) {
        const appRow = await db
          .select({ company_id: applications.company_id })
          .from(applications)
          .where(eq(applications.id, item.app_id))
          .limit(1)
        if (appRow[0]?.company_id) {
          await db.update(companies)
            .set({ speculative_last_sent_at: now })
            .where(eq(companies.id, appRow[0].company_id))
        }
      }

      await db.insert(logs).values({
        event_type: 'email_send', source: 'gmail', status: 'success',
        message: `Sent to ${item.apply_email} for ${logTarget}`,
      })

      sent++
    } catch (err) {
      const msg = (err as Error).message
      errors.push(msg)
      await db.update(send_queue).set({ status: 'failed', error: msg, sent_at: now }).where(eq(send_queue.id, item.queue_id))
    }
  }

  return NextResponse.json({ ok: true, sent, errors })
}
