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

  // 0011: hires_emea + hires_emea_evidence on companies; scored_by on job_scores
  try {
    await db.execute(sql`ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "hires_emea" boolean DEFAULT false NOT NULL`)
    results.push('hires_emea: ok')
  } catch (e) {
    results.push(`hires_emea: ${e}`)
  }

  try {
    await db.execute(sql`ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "hires_emea_evidence" text`)
    results.push('hires_emea_evidence: ok')
  } catch (e) {
    results.push(`hires_emea_evidence: ${e}`)
  }

  try {
    await db.execute(sql`ALTER TABLE "job_scores" ADD COLUMN IF NOT EXISTS "scored_by" text DEFAULT 'haiku'`)
    results.push('scored_by: ok')
  } catch (e) {
    results.push(`scored_by: ${e}`)
  }

  // 0012: ats_form_data column on applications
  try {
    await db.execute(sql`ALTER TABLE "applications" ADD COLUMN IF NOT EXISTS "ats_form_data" jsonb`)
    results.push('ats_form_data: ok')
  } catch (e) {
    results.push(`ats_form_data: ${e}`)
  }

  return NextResponse.json({ ok: true, results })
}
