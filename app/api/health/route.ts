import { db } from '@/lib/db'
import { logs } from '@/lib/db/schema'
import { desc, eq } from 'drizzle-orm'
import { NextResponse } from 'next/server'

export const revalidate = 0

export async function GET() {
  const checks: Record<string, boolean | string> = {}

  // DB reachability — boolean only, 5s timeout
  try {
    await Promise.race([
      db.select({ id: logs.id }).from(logs).limit(1),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ])
    checks.db = true
  } catch {
    checks.db = false
  }

  // Key presence — boolean only, no key names or values
  checks.ai_configured = Boolean(process.env.ANTHROPIC_API_KEY)
  checks.hunter_configured = Boolean(process.env.HUNTER_API_KEY)

  // Last cron run status — boolean/status only, no timestamps or details
  const cronEvents = ['ingest', 'score', 'send', 'gmail_poll'] as const
  try {
    await Promise.race([
      (async () => {
        for (const event of cronEvents) {
          const rows = await db
            .select({ status: logs.status })
            .from(logs)
            .where(eq(logs.event_type, event))
            .orderBy(desc(logs.created_at))
            .limit(1)
          checks[`cron_${event}`] = rows[0]?.status ?? 'never'
        }
      })(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 8000)),
    ])
  } catch {
    checks.cron_logs = false
  }

  const allOk = checks.db === true
  return NextResponse.json(
    { status: allOk ? 'ok' : 'degraded', checks },
    { status: allOk ? 200 : 503 }
  )
}
