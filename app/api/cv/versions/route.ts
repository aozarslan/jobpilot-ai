import { db } from '@/lib/db'
import { cv_versions } from '@/lib/db/schema'
import { desc } from 'drizzle-orm'
import { getSession } from '@/lib/auth/session'
import { NextRequest, NextResponse } from 'next/server'

// GET /api/cv/versions — list all CV versions (no pdf_data)
export async function GET(req: NextRequest) {
  const session = await getSession()
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const versions = await db
    .select({
      variant:    cv_versions.variant,
      version:    cv_versions.version,
      approved:   cv_versions.approved,
      filename:   cv_versions.filename,
      created_at: cv_versions.created_at,
    })
    .from(cv_versions)
    .orderBy(desc(cv_versions.created_at))

  return NextResponse.json({ versions })
}
