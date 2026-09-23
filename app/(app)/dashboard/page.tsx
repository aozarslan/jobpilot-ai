import { db } from '@/lib/db'
import { jobs, job_scores, applications } from '@/lib/db/schema'
import { eq, desc, sql } from 'drizzle-orm'
import { DashboardClient } from './client'

export const revalidate = 0

export default async function DashboardPage() {
  // Load queued jobs (include canary fields)
  const jobRows = await db
    .select()
    .from(jobs)
    .where(eq(jobs.status, 'queued'))
    .orderBy(desc(jobs.ingested_at))
    .limit(50)

  // Load scores and applications for these jobs
  const jobIds = jobRows.map(j => j.id)

  const [scoreRows, appRows] = await Promise.all([
    jobIds.length
      ? db.select().from(job_scores).where(sql`${job_scores.job_id} = ANY(${sql.raw(`ARRAY[${jobIds.map(id => `'${id}'`).join(',')}]::uuid[]`)})`)
      : [],
    jobIds.length
      ? db.select().from(applications).where(sql`${applications.job_id} = ANY(${sql.raw(`ARRAY[${jobIds.map(id => `'${id}'`).join(',')}]::uuid[]`)})`)
      : [],
  ])

  // Merge scores and applications into job rows
  const scoreMap = new Map(scoreRows.map(s => [s.job_id, s]))
  const appMap = new Map<string, typeof appRows[0][]>()
  for (const a of appRows) {
    if (!a.job_id) continue
    if (!appMap.has(a.job_id)) appMap.set(a.job_id, [])
    appMap.get(a.job_id)!.push(a)
  }

  const enrichedJobs = jobRows.map(j => ({
    ...j,
    job_scores: scoreMap.get(j.id) ? [scoreMap.get(j.id)] : [],
    applications: appMap.get(j.id) ?? [],
  }))

  // Load pipeline counts
  const [jobCountRows, appCountRows] = await Promise.all([
    db.select({ status: jobs.status, count: sql<number>`count(*)` }).from(jobs).groupBy(jobs.status),
    db.select({ status: applications.status, count: sql<number>`count(*)` }).from(applications).groupBy(applications.status),
  ])

  const counts: Record<string, number> = {}
  for (const r of jobCountRows) if (r.status) counts[r.status] = Number(r.count)
  for (const r of appCountRows) if (r.status) counts[r.status] = Number(r.count)

  return <DashboardClient jobs={enrichedJobs as Parameters<typeof DashboardClient>[0]['jobs']} counts={counts} />
}
