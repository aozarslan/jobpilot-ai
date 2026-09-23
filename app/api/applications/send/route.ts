import { db } from '@/lib/db'
import { applications, jobs, preferences, send_queue, logs } from '@/lib/db/schema'
import { eq, lte, asc } from 'drizzle-orm'
import { getSession } from '@/lib/auth/session'
import { NextRequest, NextResponse } from 'next/server'
import { sendEmail } from '@/lib/gmail/send'

// POST /api/applications/send
// Processes the send queue — called by cron or manually
export async function POST(req: NextRequest) {
  const cronSecret = req.headers.get('x-cron-secret')
  if (cronSecret !== process.env.CRON_SECRET) {
    const session = await getSession()
    if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const now = new Date()

  // Load Gmail credentials
  const prefsRows = await db
    .select({
      gmail_access_token:  preferences.gmail_access_token,
      gmail_refresh_token: preferences.gmail_refresh_token,
      gmail_token_expiry:  preferences.gmail_token_expiry,
      gmail_email:         preferences.gmail_email,
    })
    .from(preferences)
    .limit(1)

  const prefs = prefsRows[0]
  if (!prefs?.gmail_access_token || !prefs?.gmail_refresh_token) {
    // Not an error — log as skipped and return ok so cron doesn't alarm
    await db.insert(logs).values({
      event_type: 'send',
      source: 'gmail',
      status: 'skipped',
      message: 'Gmail not connected — skipping send queue',
    })
    return NextResponse.json({ ok: true, sent: 0, message: 'Gmail not connected' })
  }

  // Get due queue items with their applications and jobs
  const dueQueueItems = await db
    .select({
      queue_id:        send_queue.id,
      app_id:          applications.id,
      email_body:      applications.email_body,
      apply_email:     applications.apply_email,
      cv_variant:      applications.cv_variant,
      job_title:       jobs.title,
      job_company:     jobs.company_name,
    })
    .from(send_queue)
    .leftJoin(applications, eq(send_queue.application_id, applications.id))
    .leftJoin(jobs, eq(applications.job_id, jobs.id))
    .where(lte(send_queue.scheduled_at, now))
    .orderBy(asc(send_queue.scheduled_at))
    .limit(1)

  if (!dueQueueItems.length) return NextResponse.json({ ok: true, sent: 0 })

  let sent = 0
  const errors: string[] = []

  for (const item of dueQueueItems) {
    if (!item.app_id) continue

    // Skip if no email target (ATS apply handled separately)
    if (!item.apply_email) {
      await db.update(send_queue).set({ status: 'failed', error: 'No apply_email set', sent_at: now }).where(eq(send_queue.id, item.queue_id))
      await db.update(applications).set({ status: 'applied_via_ats' }).where(eq(applications.id, item.app_id))
      continue
    }

    try {
      const { threadId, messageId } = await sendEmail({
        to: item.apply_email,
        subject: `Application – ${item.job_title}`,
        body: item.email_body ?? '',
        accessToken: prefs.gmail_access_token!,
        refreshToken: prefs.gmail_refresh_token!,
        tokenExpiry: prefs.gmail_token_expiry ? new Date(prefs.gmail_token_expiry) : null,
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

      await db.insert(logs).values({
        event_type: 'email_send',
        source: 'gmail',
        status: 'success',
        message: `Sent to ${item.apply_email} for ${item.job_title} at ${item.job_company}`,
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
