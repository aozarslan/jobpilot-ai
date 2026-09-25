import { db } from '@/lib/db'
import { applications } from '@/lib/db/schema'
import { eq } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'

const ALLOWED_STATUSES = [
  'draft', 'approved', 'sent', 'applied_via_ats',
  'replied', 'interview', 'rejected', 'withdrawn', 'review_manually',
]

// POST /api/applications/[id]/status
// Session-authenticated: update application status
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession()
  if (!session?.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params
  const { status } = await req.json()

  if (!ALLOWED_STATUSES.includes(status)) {
    return NextResponse.json({ error: `Invalid status: ${status}` }, { status: 400 })
  }

  await db
    .update(applications)
    .set({ status, updated_at: new Date() })
    .where(eq(applications.id, id))

  return NextResponse.json({ ok: true })
}
