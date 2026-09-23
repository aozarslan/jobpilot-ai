import { db } from '@/lib/db'
import { jobs } from '@/lib/db/schema'
import { eq, sql } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { detectAndStripCanary } from '@/lib/jobs/canary'

// POST /api/cron/scan-canary — scan all unscanned jobs for AI canary traps
// cron-secret required; safe to re-run (skips already-flagged rows)
export async function POST(req: NextRequest) {
  if (req.headers.get('x-cron-secret') !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const body = await req.json().catch(() => ({}))
  const limit: number = typeof body.limit === 'number' ? body.limit : 5000

  // Use proper Drizzle helpers instead of raw sql template for column IS NULL checks
  const { isNull, isNotNull, and } = await import('drizzle-orm')
  let rows: { id: string; description: string | null; company_name: string; title: string }[]
  try {
    rows = await db
      .select({ id: jobs.id, description: jobs.description, company_name: jobs.company_name, title: jobs.title })
      .from(jobs)
      .where(and(isNull(jobs.ai_canary), isNotNull(jobs.description)))
      .limit(limit)
  } catch (err) {
    const e = err as Error & { cause?: Error }
    return NextResponse.json({ error: 'DB query failed', detail: e.message, cause: e.cause?.message }, { status: 500 })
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
      // Mark as clean so we skip it next time
      await db.update(jobs)
        .set({ ai_canary: false })
        .where(eq(jobs.id, row.id))
    }
  }

  return NextResponse.json({
    ok: true,
    scanned,
    flagged,
    examples,
  })
}
