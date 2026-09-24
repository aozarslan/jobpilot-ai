import { db } from '@/lib/db'
import { applications, companies, send_queue } from '@/lib/db/schema'
import { eq, and, gte, sql } from 'drizzle-orm'
import { getSession } from '@/lib/auth/session'
import { NextRequest, NextResponse } from 'next/server'
import { randInt } from '@/lib/utils'
import { desc } from 'drizzle-orm'

const SPECULATIVE_MAX_PER_DAY = 5
const SPECULATIVE_COOLDOWN_DAYS = 90

// POST /api/companies/[id]/speculative/approve
// Body: { applicationId: string, email_body?: string }
// Approves a speculative draft and queues it for sending.
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession()
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id: companyId } = await params
  const { applicationId, email_body } = await req.json()
  if (!applicationId) return NextResponse.json({ error: 'applicationId required' }, { status: 400 })

  // Load company
  const companyRows = await db.select().from(companies).where(eq(companies.id, companyId)).limit(1)
  if (!companyRows[0]) return NextResponse.json({ error: 'Company not found' }, { status: 404 })
  const company = companyRows[0]

  // Load application
  const appRows = await db
    .select({ id: applications.id, status: applications.status, apply_email: applications.apply_email })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.company_id, companyId)))
    .limit(1)
  if (!appRows[0]) return NextResponse.json({ error: 'Application not found' }, { status: 404 })
  const app = appRows[0]

  // 90-day cooldown per company
  if (company.speculative_last_sent_at) {
    const cooldownMs = SPECULATIVE_COOLDOWN_DAYS * 24 * 60 * 60 * 1000
    if (Date.now() - company.speculative_last_sent_at.getTime() < cooldownMs) {
      const nextOk = new Date(company.speculative_last_sent_at.getTime() + cooldownMs)
      return NextResponse.json({ error: `Speculative cooldown active — next allowed ${nextOk.toDateString()}` }, { status: 429 })
    }
  }

  // Max 5 speculative emails/day
  const todayStart = new Date()
  todayStart.setHours(0, 0, 0, 0)
  const sentTodayRows = await db
    .select({ id: applications.id })
    .from(applications)
    .where(sql`${applications.source} = 'speculative' AND ${applications.status} = 'sent' AND ${applications.sent_at} >= ${todayStart}`)
  if (sentTodayRows.length >= SPECULATIVE_MAX_PER_DAY) {
    return NextResponse.json({ error: `Daily speculative limit (${SPECULATIVE_MAX_PER_DAY}) reached` }, { status: 429 })
  }

  if (!app.apply_email) {
    return NextResponse.json({ error: 'No apply_email on this application' }, { status: 400 })
  }

  // Apply any edits + mark approved
  const updates: Record<string, unknown> = { status: 'approved', updated_at: new Date() }
  if (email_body !== undefined) updates.email_body = email_body

  await db.update(applications).set(updates).where(eq(applications.id, applicationId))

  // Schedule send: offset 2-8 min after the latest pending send
  const lastQueued = await db
    .select({ scheduled_at: send_queue.scheduled_at })
    .from(send_queue)
    .where(eq(send_queue.status, 'pending'))
    .orderBy(desc(send_queue.scheduled_at))
    .limit(1)

  const baseTime = lastQueued[0]
    ? new Date(lastQueued[0].scheduled_at).getTime()
    : Date.now()

  const scheduledAt = new Date(baseTime + randInt(2, 8) * 60 * 1000)

  await db.insert(send_queue).values({
    application_id: applicationId,
    scheduled_at: scheduledAt,
    status: 'pending',
  })

  return NextResponse.json({ ok: true, scheduledAt })
}
