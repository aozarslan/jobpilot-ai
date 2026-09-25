import { db } from '@/lib/db'
import { jobs, preferences } from '@/lib/db/schema'
import { eq, and } from 'drizzle-orm'
import { getSession } from '@/lib/auth/session'
import { NextRequest, NextResponse } from 'next/server'

// POST /api/internal/blacklist-company
// Body: { company_name: string }
// Adds a company to the blacklist and moves all their queued jobs to 'skipped'.
export async function POST(req: NextRequest) {
  const cronSecret = req.headers.get('x-cron-secret')
  if (cronSecret !== process.env.CRON_SECRET) {
    const session = await getSession()
    if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { company_name } = await req.json()
  if (!company_name) return NextResponse.json({ error: 'company_name required' }, { status: 400 })

  const prefsRows = await db.select({ id: preferences.id, blacklisted_companies: preferences.blacklisted_companies })
    .from(preferences).limit(1)

  if (!prefsRows[0]) return NextResponse.json({ error: 'No preferences row' }, { status: 500 })

  const updated = [...new Set([...(prefsRows[0].blacklisted_companies ?? []), company_name])]
  await db.update(preferences).set({ blacklisted_companies: updated }).where(eq(preferences.id, prefsRows[0].id))

  const skipped = await db.update(jobs)
    .set({ status: 'skipped' })
    .where(and(eq(jobs.company_name, company_name), eq(jobs.status, 'queued')))

  return NextResponse.json({ ok: true, company_name, blacklist: updated, skipped_queued: true })
}
