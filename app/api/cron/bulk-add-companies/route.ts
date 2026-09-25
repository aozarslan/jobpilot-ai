import { db } from '@/lib/db'
import { companies } from '@/lib/db/schema'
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

// POST /api/cron/bulk-add-companies
// Inserts verified companies, skipping duplicates. Cron-secret auth only.
export async function POST(req: NextRequest) {
  const cronSecret = req.headers.get('x-cron-secret')
  if (cronSecret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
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
      results.push({ name: c.name, status: 'skipped' })
    }
  }

  const inserted = results.filter(r => r.status === 'inserted').length
  const skipped  = results.filter(r => r.status === 'skipped').length

  return NextResponse.json({ ok: true, inserted, skipped, results })
}
