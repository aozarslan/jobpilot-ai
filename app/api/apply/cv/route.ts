import { db } from '@/lib/db'
import { cv_versions } from '@/lib/db/schema'
import { eq, desc } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { cronSecretValid } from '@/lib/auth/cron-secret'
import * as fs from 'fs'
import * as path from 'path'

// GET /api/apply/cv?variant=global|tr
// Returns the approved CV PDF as application/pdf.
export async function GET(req: NextRequest) {
  if (!cronSecretValid(req.headers.get('x-cron-secret'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const variant = (req.nextUrl.searchParams.get('variant') ?? 'global') as 'global' | 'tr'
  if (!['global', 'tr'].includes(variant)) {
    return NextResponse.json({ error: 'variant must be global or tr' }, { status: 400 })
  }

  // Try DB first
  const rows = await db
    .select({ pdf_data: cv_versions.pdf_data, filename: cv_versions.filename })
    .from(cv_versions)
    .where(eq(cv_versions.variant, variant))
    .orderBy(desc(cv_versions.version))
    .limit(1)

  if (rows[0]) {
    const buffer = rows[0].pdf_data as Buffer
    const uint8 = new Uint8Array(buffer)
    return new NextResponse(uint8, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${rows[0].filename}"`,
        'Content-Length': String(buffer.length),
      },
    })
  }

  // Fallback to filesystem
  const fallbackPath = path.join(process.cwd(), 'cv', 'Ali_Ozarslan_CV_.pdf')
  if (fs.existsSync(fallbackPath)) {
    const buffer = fs.readFileSync(fallbackPath)
    const uint8 = new Uint8Array(buffer)
    return new NextResponse(uint8, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="Ali_Ozarslan_CV.pdf"',
        'Content-Length': String(buffer.length),
      },
    })
  }

  return NextResponse.json({ error: `No CV found for variant '${variant}'` }, { status: 404 })
}
