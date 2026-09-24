import { db } from '@/lib/db'
import { companies } from '@/lib/db/schema'
import { eq } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'

// POST /api/companies/[id]/check — mark company careers page as checked now
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession()
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params

  const [updated] = await db
    .update(companies)
    .set({ last_checked_at: new Date() })
    .where(eq(companies.id, id))
    .returning({ id: companies.id, last_checked_at: companies.last_checked_at })

  if (!updated) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  return NextResponse.json({ ok: true, last_checked_at: updated.last_checked_at })
}
