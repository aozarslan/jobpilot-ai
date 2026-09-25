import { db } from '@/lib/db'
import { sql } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'

// POST /api/cron/apply-pending-migrations
// Runs idempotent schema patches that Drizzle's auto-migrator may have missed.
export async function POST(req: NextRequest) {
  const cronSecret = req.headers.get('x-cron-secret')
  if (cronSecret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const results: string[] = []

  // 0010: answer_bank column on profile
  try {
    await db.execute(sql`ALTER TABLE "profile" ADD COLUMN IF NOT EXISTS "answer_bank" jsonb`)
    results.push('answer_bank: ok')
  } catch (e) {
    results.push(`answer_bank: ${e}`)
  }

  return NextResponse.json({ ok: true, results })
}
