import { db } from '@/lib/db'
import { cv_versions } from '@/lib/db/schema'
import { eq, and } from 'drizzle-orm'
import { getSession } from '@/lib/auth/session'
import { NextRequest, NextResponse } from 'next/server'

// POST /api/cv/approve
// Body: { variant: string, version: number }
export async function POST(req: NextRequest) {
  const session = await getSession()
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { variant, version } = await req.json()
  if (!variant || version == null) return NextResponse.json({ error: 'variant and version required' }, { status: 400 })

  const result = await db
    .update(cv_versions)
    .set({ approved: true })
    .where(and(eq(cv_versions.variant, variant), eq(cv_versions.version, version)))
    .returning({ id: cv_versions.id, variant: cv_versions.variant, version: cv_versions.version })

  if (!result[0]) return NextResponse.json({ error: 'CV version not found' }, { status: 404 })

  return NextResponse.json({ ok: true, approved: result[0] })
}

// DELETE /api/cv/approve — unapprove (for testing / re-review)
export async function DELETE(req: NextRequest) {
  const session = await getSession()
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { variant, version } = await req.json()
  if (!variant || version == null) return NextResponse.json({ error: 'variant and version required' }, { status: 400 })

  await db
    .update(cv_versions)
    .set({ approved: false })
    .where(and(eq(cv_versions.variant, variant), eq(cv_versions.version, version)))

  return NextResponse.json({ ok: true })
}
