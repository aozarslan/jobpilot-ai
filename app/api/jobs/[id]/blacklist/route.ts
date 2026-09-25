import { db } from '@/lib/db'
import { jobs, preferences } from '@/lib/db/schema'
import { eq, and } from 'drizzle-orm'
import { getSession } from '@/lib/auth/session'
import { NextRequest, NextResponse } from 'next/server'

export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const cronSecret = _req.headers.get('x-cron-secret')
  if (cronSecret !== process.env.CRON_SECRET) {
    const session = await getSession()
    if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { id } = await params

  // Get the company name
  const jobRows = await db.select({ company_name: jobs.company_name }).from(jobs).where(eq(jobs.id, id)).limit(1)
  if (!jobRows[0]) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  const companyName = jobRows[0].company_name

  // Add to blacklist
  const prefsRows = await db.select({ id: preferences.id, blacklisted_companies: preferences.blacklisted_companies }).from(preferences).limit(1)
  if (prefsRows[0]) {
    const updated = [...new Set([...(prefsRows[0].blacklisted_companies ?? []), companyName])]
    await db.update(preferences).set({ blacklisted_companies: updated }).where(eq(preferences.id, prefsRows[0].id))
  }

  // Skip all queued jobs from this company
  await db.update(jobs).set({ status: 'skipped' }).where(and(eq(jobs.company_name, companyName), eq(jobs.status, 'queued')))

  return NextResponse.json({ ok: true })
}
