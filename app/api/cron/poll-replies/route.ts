import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { preferences, applications, logs } from '@/lib/db/schema'
import { eq } from 'drizzle-orm'
import { pollReplies } from '@/lib/gmail/poll'
import { addDays } from 'date-fns'

// Polls Gmail for replies and flags follow-ups due after 7 days
// Schedule: 0 */4 * * * UTC
// Always returns 200 — cron crashes if we return 4xx/5xx
export async function GET(req: NextRequest) {
  if (!req.headers.get('x-cron-secret') || req.headers.get('x-cron-secret') !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    // Load Gmail credentials
    const prefsRows = await db
      .select({
        gmail_access_token:  preferences.gmail_access_token,
        gmail_refresh_token: preferences.gmail_refresh_token,
        gmail_token_expiry:  preferences.gmail_token_expiry,
      })
      .from(preferences)
      .limit(1)

    const prefs = prefsRows[0]

    // No token → skip gracefully
    if (!prefs?.gmail_access_token) {
      return NextResponse.json({ ok: true, skipped: true, reason: 'no_token' })
    }

    // Expired token → skip gracefully (don't attempt API calls)
    if (prefs.gmail_token_expiry && new Date(prefs.gmail_token_expiry) < new Date()) {
      return NextResponse.json({ ok: true, skipped: true, reason: 'token_expired' })
    }

    // Get sent applications with thread IDs
    const appRows = await db
      .select({
        id:                applications.id,
        gmail_thread_id:   applications.gmail_thread_id,
        sent_at:           applications.sent_at,
        status:            applications.status,
        follow_up_drafted: applications.follow_up_drafted,
      })
      .from(applications)
      .where(eq(applications.status, 'sent'))

    const apps = appRows.filter(a => a.gmail_thread_id !== null)
    if (!apps.length) return NextResponse.json({ ok: true, checked: 0 })

    const threadIds = apps.map(a => a.gmail_thread_id!)
    const results = await pollReplies(
      threadIds,
      prefs.gmail_access_token!,
      prefs.gmail_refresh_token!,
      prefs.gmail_token_expiry ? new Date(prefs.gmail_token_expiry) : null
    )

    let updated = 0
    let followUpsDrafted = 0

    for (const app of apps) {
      const result = results.get(app.gmail_thread_id!)
      if (!result) continue

      if (result.hasReply) {
        await db.update(applications).set({
          status: 'replied',
          last_reply_at: result.lastMessageDate ?? new Date(),
        }).where(eq(applications.id, app.id))
        updated++
      } else if (!app.follow_up_drafted && app.sent_at) {
        const followUpDue = addDays(new Date(app.sent_at), 7)
        if (new Date() >= followUpDue) {
          await db.update(applications).set({ follow_up_drafted: true }).where(eq(applications.id, app.id))
          followUpsDrafted++
        }
      }
    }

    await db.insert(logs).values({
      event_type: 'gmail_poll',
      status: 'success',
      message: `Checked ${apps.length} threads, ${updated} replies, ${followUpsDrafted} follow-ups flagged`,
      metadata: { checked: apps.length, updated, followUpsDrafted },
    })

    return NextResponse.json({ ok: true, checked: apps.length, updated, followUpsDrafted })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // Log the error but return 200 so curl doesn't mark the cron as crashed
    console.error('[poll-replies] unhandled error:', message)
    try {
      await db.insert(logs).values({
        event_type: 'gmail_poll',
        status: 'error',
        message: `Poll error: ${message}`,
      })
    } catch { /* ignore logging failure */ }
    return NextResponse.json({ ok: true, skipped: true, error: message })
  }
}
