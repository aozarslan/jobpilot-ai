import { db } from '@/lib/db'
import { jobs, job_scores, applications } from '@/lib/db/schema'
import { eq, desc, sql } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'

// GET /api/cron/digest
// Generates a daily digest HTML preview. Returns 503 unless DIGEST_ENABLED=true.
// Cron-secret auth.
export async function GET(req: NextRequest) {
  const cronSecret = req.headers.get('x-cron-secret')
  if (cronSecret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (process.env.DIGEST_ENABLED !== 'true') {
    return NextResponse.json({ error: 'Digest disabled (DIGEST_ENABLED not set to true)' }, { status: 503 })
  }

  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000)
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)

  const [topJobs, followUps, recentReplies] = await Promise.all([
    // Yesterday's queued jobs
    db
      .select({
        id: jobs.id, title: jobs.title, company_name: jobs.company_name,
        location: jobs.location, apply_url: jobs.apply_url,
        fit_score: job_scores.fit_score,
        eligible_from_turkey: job_scores.eligible_from_turkey,
        reason: job_scores.reason,
      })
      .from(jobs)
      .innerJoin(job_scores, eq(job_scores.job_id, jobs.id))
      .where(sql`${jobs.status} = 'queued' AND ${job_scores.scored_at} >= ${yesterday.toISOString()}`)
      .orderBy(desc(job_scores.fit_score))
      .limit(10),

    // Follow-ups due
    db.execute(sql`
      SELECT a.id, j.company_name, j.title, a.sent_at
      FROM applications a JOIN jobs j ON j.id = a.job_id
      WHERE a.status IN ('sent', 'applied_via_ats')
        AND a.sent_at < ${sevenDaysAgo.toISOString()}
        AND a.last_reply_at IS NULL
      ORDER BY a.sent_at ASC LIMIT 5
    `),

    // Recent replies
    db.execute(sql`
      SELECT a.id, j.company_name, j.title, a.status, a.updated_at
      FROM applications a JOIN jobs j ON j.id = a.job_id
      WHERE a.status IN ('replied', 'interview')
        AND a.updated_at >= ${sevenDaysAgo.toISOString()}
      ORDER BY a.updated_at DESC LIMIT 5
    `),
  ])

  const html = renderDigest(topJobs, followUps as unknown as FollowUp[], recentReplies as unknown as ReplyRow[])
  return new NextResponse(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
}

interface FollowUp {
  id: string; company_name: string; title: string; sent_at: string
}
interface ReplyRow {
  id: string; company_name: string; title: string; status: string; updated_at: string
}
interface TopJob {
  id: string; title: string; company_name: string; location: string | null
  apply_url: string | null; fit_score: number | null; eligible_from_turkey: string | null; reason: string | null
}

function renderDigest(topJobs: TopJob[], followUps: FollowUp[], replies: ReplyRow[]): string {
  const date = new Date().toLocaleDateString('en-GB', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })

  const jobRows = topJobs.length
    ? topJobs.map(j => `
        <tr style="border-bottom:1px solid #e5e7eb">
          <td style="padding:8px 12px;font-weight:500">${esc(j.company_name)}</td>
          <td style="padding:8px 12px">${esc(j.title)}</td>
          <td style="padding:8px 12px;text-align:center">
            <span style="background:${scoreColor(j.fit_score)};color:white;padding:2px 8px;border-radius:9999px;font-size:12px">${j.fit_score ?? '?'}</span>
          </td>
          <td style="padding:8px 12px;font-size:12px;color:#6b7280">${esc(j.eligible_from_turkey ?? 'unclear')}</td>
          <td style="padding:8px 12px">${j.apply_url ? `<a href="${esc(j.apply_url)}" style="color:#2563eb">Apply</a>` : ''}</td>
        </tr>`).join('')
    : '<tr><td colspan="5" style="padding:16px;text-align:center;color:#9ca3af">No new jobs scored yesterday</td></tr>'

  const followUpRows = followUps.length
    ? followUps.map(f => `
        <li style="padding:4px 0">${esc(f.company_name)} — ${esc(f.title)} <span style="color:#9ca3af;font-size:12px">(sent ${new Date(f.sent_at).toLocaleDateString()})</span></li>`).join('')
    : '<li style="color:#9ca3af">None due</li>'

  const replyRows = replies.length
    ? replies.map(r => `
        <li style="padding:4px 0">${esc(r.company_name)} — ${esc(r.title)} <span style="background:#d1fae5;color:#065f46;padding:2px 6px;border-radius:4px;font-size:11px">${esc(r.status)}</span></li>`).join('')
    : '<li style="color:#9ca3af">None this week</li>'

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>JobPilot Digest — ${date}</title></head>
<body style="font-family:system-ui,sans-serif;max-width:700px;margin:40px auto;color:#1f2937;padding:0 16px">
  <h1 style="font-size:22px;border-bottom:2px solid #2563eb;padding-bottom:8px">JobPilot Daily Digest</h1>
  <p style="color:#6b7280;font-size:14px">${date}</p>

  <h2 style="font-size:16px;margin-top:24px">New Top Jobs</h2>
  <table style="width:100%;border-collapse:collapse;font-size:14px">
    <thead>
      <tr style="background:#f9fafb;text-align:left">
        <th style="padding:8px 12px">Company</th>
        <th style="padding:8px 12px">Role</th>
        <th style="padding:8px 12px;text-align:center">Score</th>
        <th style="padding:8px 12px">Eligible</th>
        <th style="padding:8px 12px">Apply</th>
      </tr>
    </thead>
    <tbody>${jobRows}</tbody>
  </table>

  <h2 style="font-size:16px;margin-top:24px">Follow-ups Due</h2>
  <ul style="list-style:none;padding:0;font-size:14px">${followUpRows}</ul>

  <h2 style="font-size:16px;margin-top:24px">Recent Replies</h2>
  <ul style="list-style:none;padding:0;font-size:14px">${replyRows}</ul>

  <p style="color:#9ca3af;font-size:12px;margin-top:32px;border-top:1px solid #e5e7eb;padding-top:12px">
    Generated by JobPilot · ${new Date().toISOString()}
  </p>
</body>
</html>`
}

function esc(s: string | null | undefined): string {
  return (s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function scoreColor(score: number | null): string {
  if (!score) return '#9ca3af'
  if (score >= 80) return '#059669'
  if (score >= 65) return '#d97706'
  return '#dc2626'
}
