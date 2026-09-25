import { db } from '@/lib/db'
import { companies } from '@/lib/db/schema'
import { getSession } from '@/lib/auth/session'
import { sql } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'

interface CompanyInput {
  name: string
  ats_type: string
  ats_board_token: string
  domain?: string
  careers_url?: string
  country?: string
  is_turkish?: boolean
  notes?: string
}

// POST /api/internal/bulk-add-companies
// Inserts verified companies, skipping duplicates.
export async function POST(req: NextRequest) {
  const cronSecret = req.headers.get('x-cron-secret')
  const sessionOk = cronSecret === process.env.CRON_SECRET

  if (!sessionOk) {
    const session = await getSession()
    if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { companies: list }: { companies: CompanyInput[] } = await req.json()
  if (!Array.isArray(list) || list.length === 0) {
    return NextResponse.json({ error: 'companies array required' }, { status: 400 })
  }

  const results: { name: string; status: 'inserted' | 'skipped' }[] = []

  for (const c of list) {
    if (!c.name || !c.ats_type || !c.ats_board_token) {
      results.push({ name: c.name ?? '?', status: 'skipped' })
      continue
    }
    try {
      await db.insert(companies).values({
        name:            c.name.trim(),
        ats_type:        c.ats_type,
        ats_board_token: c.ats_board_token,
        domain:          c.domain ?? null,
        careers_url:     c.careers_url ?? null,
        country:         c.country ?? 'US',
        is_turkish:      c.is_turkish ?? false,
        is_active:       true,
        notes:           c.notes ?? null,
      })
      results.push({ name: c.name, status: 'inserted' })
    } catch {
      // Unique constraint violation = already exists
      results.push({ name: c.name, status: 'skipped' })
    }
  }

  const inserted = results.filter(r => r.status === 'inserted').length
  const skipped  = results.filter(r => r.status === 'skipped').length

  return NextResponse.json({ ok: true, inserted, skipped, results })
}
