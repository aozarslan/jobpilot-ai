import { db } from '@/lib/db'
import { applications, jobs, logs as logsTable } from '@/lib/db/schema'
import { desc, gte, eq, ne, or, isNull } from 'drizzle-orm'
import { formatDistanceToNow } from 'date-fns'

export const revalidate = 0

export default async function StatsPage() {
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)

  const [appRows, logRows, tokenLogRows] = await Promise.all([
    db
      .select({
        status:       applications.status,
        created_at:   applications.created_at,
        sent_at:      applications.sent_at,
        job_source:   jobs.source,
      })
      .from(applications)
      .leftJoin(jobs, eq(applications.job_id, jobs.id))
      .where(or(isNull(jobs.source), ne(jobs.source, 'test')))  // exclude test emails
      .orderBy(desc(applications.created_at)),
    db.select().from(logsTable).orderBy(desc(logsTable.created_at)).limit(20),
    db
      .select({ tokens_used: logsTable.tokens_used, event_type: logsTable.event_type, created_at: logsTable.created_at })
      .from(logsTable)
      .where(gte(logsTable.created_at, thirtyDaysAgo)),
  ])

  const statusCounts = appRows.reduce((acc: Record<string, number>, a) => {
    if (a.status) acc[a.status] = (acc[a.status] ?? 0) + 1
    return acc
  }, {})

  const totalTokens = tokenLogRows.reduce((sum, l) => sum + (l.tokens_used ?? 0), 0)

  const sourceCounts = appRows.reduce((acc: Record<string, number>, a) => {
    const src = a.job_source ?? 'unknown'
    acc[src] = (acc[src] ?? 0) + 1
    return acc
  }, {})

  const totalSent = statusCounts['sent'] ?? 0
  const totalReplied = statusCounts['replied'] ?? 0
  const totalInterview = statusCounts['interview'] ?? 0
  const replyRate = totalSent > 0 ? Math.round((totalReplied / totalSent) * 100) : 0
  const interviewRate = totalSent > 0 ? Math.round((totalInterview / totalSent) * 100) : 0

  const pipeline = [
    { label: 'Queued',    value: statusCounts['queued'] ?? 0,         color: 'bg-blue-100 text-blue-700' },
    { label: 'Approved',  value: statusCounts['approved'] ?? 0,       color: 'bg-amber-100 text-amber-700' },
    { label: 'Sent',      value: totalSent,                           color: 'bg-emerald-100 text-emerald-700' },
    { label: 'ATS',       value: statusCounts['applied_via_ats'] ?? 0,color: 'bg-zinc-100 text-zinc-700' },
    { label: 'Replied',   value: totalReplied,                        color: 'bg-purple-100 text-purple-700' },
    { label: 'Interview', value: totalInterview,                      color: 'bg-indigo-100 text-indigo-700' },
    { label: 'Offer',     value: statusCounts['offer'] ?? 0,          color: 'bg-green-100 text-green-700' },
    { label: 'Rejected',  value: statusCounts['rejected'] ?? 0,       color: 'bg-red-100 text-red-700' },
    { label: 'Ghosted',   value: statusCounts['ghosted'] ?? 0,        color: 'bg-zinc-100 text-zinc-600' },
  ]

  return (
    <div className="max-w-3xl mx-auto py-8 px-6 space-y-8">
      <h1 className="text-xl font-bold">Stats</h1>

      {/* Key metrics */}
      <div className="grid grid-cols-3 gap-4">
        <div className="rounded-xl border border-zinc-200 bg-white p-4 text-center">
          <div className="text-3xl font-bold text-zinc-900">{totalSent}</div>
          <div className="text-xs text-zinc-500 mt-1">Total Applications</div>
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-4 text-center">
          <div className="text-3xl font-bold text-purple-600">{replyRate}%</div>
          <div className="text-xs text-zinc-500 mt-1">Reply Rate</div>
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-4 text-center">
          <div className="text-3xl font-bold text-indigo-600">{interviewRate}%</div>
          <div className="text-xs text-zinc-500 mt-1">Interview Rate</div>
        </div>
      </div>

      {/* Pipeline breakdown */}
      <div>
        <h2 className="text-sm font-semibold mb-3">Pipeline</h2>
        <div className="grid grid-cols-3 gap-2">
          {pipeline.map(({ label, value, color }) => (
            <div key={label} className={`rounded-lg px-3 py-2.5 flex items-center justify-between ${color}`}>
              <span className="text-xs font-medium">{label}</span>
              <span className="text-sm font-bold">{value}</span>
            </div>
          ))}
        </div>
      </div>

      {/* By source */}
      <div>
        <h2 className="text-sm font-semibold mb-3">Applications by Source</h2>
        <div className="space-y-2">
          {Object.entries(sourceCounts).sort(([,a],[,b]) => b - a).map(([src, count]) => (
            <div key={src} className="flex items-center gap-3">
              <div className="w-24 text-xs text-zinc-600 capitalize">{src}</div>
              <div className="flex-1 bg-zinc-100 rounded-full h-2">
                <div
                  className="bg-zinc-700 h-2 rounded-full"
                  style={{ width: `${Math.min(100, (count / Math.max(...Object.values(sourceCounts))) * 100)}%` }}
                />
              </div>
              <div className="w-6 text-xs text-right text-zinc-600">{count}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Token usage */}
      <div>
        <h2 className="text-sm font-semibold mb-1">Claude Token Usage (last 30 days)</h2>
        <p className="text-2xl font-bold text-zinc-900">{totalTokens.toLocaleString()}</p>
        <p className="text-xs text-zinc-400">≈ ${((totalTokens / 1_000_000) * 3).toFixed(4)} USD estimated</p>
      </div>

      {/* Recent logs */}
      <div>
        <h2 className="text-sm font-semibold mb-3">Recent System Logs</h2>
        <div className="space-y-1.5">
          {logRows.map(log => (
            <div key={log.id} className="flex items-start gap-3 text-xs">
              <span className={`shrink-0 mt-0.5 h-2 w-2 rounded-full ${log.status === 'success' ? 'bg-emerald-500' : log.status === 'error' ? 'bg-red-500' : 'bg-amber-500'}`} />
              <div className="flex-1 min-w-0">
                <span className="font-medium text-zinc-700">{log.event_type}</span>
                <span className="text-zinc-400 mx-1">·</span>
                <span className="text-zinc-500 truncate">{log.message}</span>
              </div>
              <span className="text-zinc-400 shrink-0">{log.created_at ? formatDistanceToNow(new Date(log.created_at), { addSuffix: true }) : ''}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
