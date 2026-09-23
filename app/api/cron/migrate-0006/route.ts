import { NextRequest, NextResponse } from 'next/server'
import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'

// One-time endpoint to apply migration 0006 (canary + first_seen_at columns)
// Delete this route once migration is confirmed applied
export async function POST(req: NextRequest) {
  if (req.headers.get('x-cron-secret') !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const results: string[] = []

  try {
    await db.execute(sql`ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "first_seen_at" timestamp DEFAULT now()`)
    results.push('first_seen_at: ok')
  } catch (e) { results.push(`first_seen_at: ${(e as Error).message}`) }

  try {
    await db.execute(sql`ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "ai_canary" boolean DEFAULT false`)
    results.push('ai_canary: ok')
  } catch (e) { results.push(`ai_canary: ${(e as Error).message}`) }

  try {
    await db.execute(sql`ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "canary_snippet" text`)
    results.push('canary_snippet: ok')
  } catch (e) { results.push(`canary_snippet: ${(e as Error).message}`) }

  try {
    await db.execute(sql`UPDATE "jobs" SET "first_seen_at" = "ingested_at" WHERE "first_seen_at" IS NULL`)
    results.push('backfill first_seen_at: ok')
  } catch (e) { results.push(`backfill: ${(e as Error).message}`) }

  // Reset ai_canary to NULL so scan-canary can scan all rows
  // (migration set DEFAULT false which marks everything as "clean" before scanning)
  try {
    const reset = await db.execute(sql`UPDATE "jobs" SET "ai_canary" = NULL WHERE "ai_canary" = false`)
    results.push(`reset ai_canary to NULL: ok`)
  } catch (e) { results.push(`reset ai_canary: ${(e as Error).message}`) }

  // Also record in drizzle migrations table so the migrator knows 0006 is applied
  try {
    await db.execute(sql`
      INSERT INTO drizzle.__drizzle_migrations (hash, created_at)
      VALUES ('0006_canary_and_first_seen', extract(epoch from now()) * 1000)
      ON CONFLICT DO NOTHING
    `)
    results.push('drizzle_migrations: ok')
  } catch (e) { results.push(`drizzle_migrations: ${(e as Error).message}`) }

  return NextResponse.json({ ok: true, results })
}
