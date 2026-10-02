import { db } from '@/lib/db'
import { jobs, job_scores } from '@/lib/db/schema'
import { eq } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { cronSecretValid } from '@/lib/auth/cron-secret'

// POST /api/apply/mark-ineligible
// Body: { jobId: string, evidence: string }
// Marks a job as geo-restricted (not eligible from Turkey) based on form-time evidence.
export async function POST(req: NextRequest) {
  if (!cronSecretValid(req.headers.get('x-cron-secret'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const body = await req.json() as { jobId?: string; evidence?: string }
  const { jobId, evidence } = body

  if (!jobId) return NextResponse.json({ error: 'jobId required' }, { status: 400 })

  // Mark job as skipped (geo-restricted)
  await db.update(jobs).set({ status: 'skipped', remote_eligible: false }).where(eq(jobs.id, jobId))
  // Update eligibility score to 'no'
  await db
    .update(job_scores)
    .set({ eligible_from_turkey: 'no' })
    .where(eq(job_scores.job_id, jobId))

  return NextResponse.json({ ok: true, jobId })
}
