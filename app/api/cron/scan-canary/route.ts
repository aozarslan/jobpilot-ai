import { db } from '@/lib/db'
import { jobs } from '@/lib/db/schema'
import { eq, isNull, isNotNull, and, or } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { detectAndStripCanary } from '@/lib/jobs/canary'

// POST /api/cron/scan-canary — scan all unscanned jobs for AI canary traps
// cron-secret required; safe to re-run (skips already-flagged rows)
// Body: { limit?: number, rescan?: boolean }
//   rescan=true: also re-scan rows already marked false (needed after initial migration)
export async function POST(req: NextRequest) {
  if (req.headers.get('x-cron-secret') !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const body = await req.json().catch(() => ({}))
  const limit: number = typeof body.limit === 'number' ? body.limit : 5000
  const rescan: boolean = body.rescan === true

  // If rescan=true, pick up NULL and false rows; otherwise only NULL (unscanned)
  const whereClause = rescan
    ? and(or(isNull(jobs.ai_canary), eq(jobs.ai_canary, false)), isNotNull(jobs.description))
    : and(isNull(jobs.ai_canary), isNotNull(jobs.description))

  let rows: { id: string; description: string | null; company_name: string; title: string }[]
  try {
    rows = await db
      .select({ id: jobs.id, description: jobs.description, company_name: jobs.company_name, title: jobs.title })
      .from(jobs)
      .where(whereClause)
      .limit(limit)
  } catch (err) {
    const e = err as Error & { cause?: unknown }
    return NextResponse.json({ error: 'main query failed', detail: e.message, rawCause: String(e.cause) }, { status: 500 })
  }

  let flagged = 0
  let scanned = 0
  const examples: { company: string; title: string; snippet: string }[] = []

  for (const row of rows) {
    const result = detectAndStripCanary(row.description ?? '')
    scanned++

    if (result.hasCanary) {
      flagged++
      await db.update(jobs)
        .set({ ai_canary: true, canary_snippet: result.snippet })
        .where(eq(jobs.id, row.id))

      if (examples.length < 3) {
        examples.push({
          company: row.company_name,
          title: row.title,
          snippet: result.snippet ?? '',
        })
      }
    } else {
      await db.update(jobs)
        .set({ ai_canary: false })
        .where(eq(jobs.id, row.id))
    }
  }

  return NextResponse.json({
    ok: true,
    v: 2,
    scanned,
    flagged,
    examples,
  })
}
