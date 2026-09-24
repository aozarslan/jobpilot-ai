/**
 * Shared utility: archive draft/review_manually applications whose jobs
 * have been marked ineligible. Called from the scoring pipeline,
 * eligibility rerun, and any other path that sets a job to 'skipped'.
 */
import { applications } from '../db/schema'
import { inArray, and } from 'drizzle-orm'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function archiveIneligibleApplications(db: any, jobIds: string[]): Promise<number> {
  if (!jobIds.length) return 0
  const result = await db
    .update(applications)
    .set({ status: 'archived' })
    .where(and(
      inArray(applications.job_id, jobIds),
      inArray(applications.status, ['draft', 'review_manually']),
    ))
    .returning({ id: applications.id })
  return result.length
}
