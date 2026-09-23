import { db } from '@/lib/db'
import { jobs, job_scores } from '@/lib/db/schema'
import { eq, desc, and } from 'drizzle-orm'
import { Badge } from '@/components/ui/badge'
import { formatDistanceToNow } from 'date-fns'
import Link from 'next/link'

export const revalidate = 0

export default async function JobsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; source?: string }>
}) {
  const { status = 'queued', source } = await searchParams

  const conditions = []
  if (status) conditions.push(eq(jobs.status, status))
  if (source) conditions.push(eq(jobs.source, source))

  const jobRows = await db
    .select({
      id:           jobs.id,
      title:        jobs.title,
      company_name: jobs.company_name,
      location:     jobs.location,
      source:       jobs.source,
      ingested_at:  jobs.ingested_at,
      status:       jobs.status,
      fit_score:    job_scores.fit_score,
      eligible_from_turkey: job_scores.eligible_from_turkey,
      reason:       job_scores.reason,
    })
    .from(jobs)
    .leftJoin(job_scores, eq(jobs.id, job_scores.job_id))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(jobs.ingested_at))
    .limit(100)

  const statusList = ['new', 'scoring', 'queued', 'skipped', 'same_company_hold', 'applied', 'closed']

  return (
    <div className="max-w-4xl mx-auto py-8 px-6 space-y-5">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Jobs</h1>
        <Link href="/jobs/add">
          <Badge variant="outline" className="cursor-pointer text-xs">+ Add job</Badge>
        </Link>
      </div>

      {/* Filters */}
      <div className="flex gap-6 text-xs">
        <div className="flex gap-1.5 flex-wrap">
          {statusList.map(s => (
            <Link key={s} href={`/jobs?status=${s}${source ? `&source=${source}` : ''}`}>
              <Badge variant={status === s ? 'default' : 'outline'} className="cursor-pointer capitalize">{s.replace(/_/g, ' ')}</Badge>
            </Link>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        {jobRows.map(job => (
          <div key={job.id} className="flex items-start gap-3 rounded-lg border border-zinc-200 bg-white px-4 py-3 text-sm hover:bg-zinc-50 transition-colors">
            <div className="flex-1 min-w-0">
              <div className="font-medium truncate">{job.title}</div>
              <div className="text-xs text-zinc-500 mt-0.5">{job.company_name} · {job.location || 'No location'}</div>
              {job.reason && <div className="text-xs text-zinc-400 mt-0.5 italic">"{job.reason}"</div>}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {job.fit_score !== null && (
                <Badge variant={job.fit_score >= 80 ? 'success' : job.fit_score >= 65 ? 'warning' : 'danger'}>
                  {job.fit_score}
                </Badge>
              )}
              <Badge variant="outline" className="text-[10px]">{job.source}</Badge>
              {job.ingested_at && (
                <span className="text-[10px] text-zinc-400">{formatDistanceToNow(new Date(job.ingested_at), { addSuffix: true })}</span>
              )}
            </div>
          </div>
        ))}
        {!jobRows.length && (
          <div className="text-center py-12 text-zinc-400 text-sm">No jobs with status "{status}"</div>
        )}
      </div>
    </div>
  )
}
