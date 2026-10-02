import { db } from '@/lib/db'
import { jobs, job_scores } from '@/lib/db/schema'
import { eq, sql, and, isNull } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'

// POST /api/cron/fix-apply-urls
// One-time utility:
// 1. Non-aggregator jobs (greenhouse/lever/ashby) where direct_apply_url is null:
//    set direct_apply_url = apply_url if apply_url is a known ATS domain
// 2. For apply_url with ?gh_jid= pattern (Platform.sh style): resolve to job-boards.greenhouse.io
// 3. Aggregator jobs where direct_apply_url is a board root (no /jobs/) and job is no longer live: set skipped
// 4. Return Ashby jobs from jobs table for testing
export async function POST(req: NextRequest) {
  const cronSecret = req.headers.get('x-cron-secret')
  if (cronSecret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const results: string[] = []

  // Fix 1: non-aggregator jobs with null direct_apply_url where apply_url is direct ATS
  const atsPatterns = /\b(job-boards\.greenhouse\.io|boards\.greenhouse\.io|jobs\.lever\.co|jobs\.ashbyhq\.com|apply\.workable\.com|jobs\.smartrecruiters\.com)\b/

  const noDirectUrl = await db.execute(sql`
    SELECT id, company_name, source, apply_url, direct_apply_url
    FROM jobs
    WHERE status = 'queued'
    AND direct_apply_url IS NULL
    AND source NOT IN ('wwr','remoteok','remotive','himalayas')
  `)

  let fixed = 0
  for (const row of noDirectUrl as unknown as { id: string; company_name: string; source: string; apply_url: string | null; direct_apply_url: string | null }[]) {
    const url = row.apply_url ?? ''

    // Direct ATS URL
    if (atsPatterns.test(url)) {
      await db.execute(sql`UPDATE jobs SET direct_apply_url = ${url} WHERE id = ${row.id}::uuid`)
      results.push(`fixed direct_apply_url: ${row.company_name} → ${url}`)
      fixed++
      continue
    }

    // Platform.sh / gh_jid pattern: extract greenhouse board token from company and gh_jid
    const ghJidMatch = url.match(/[?&]gh_jid=(\d+)/)
    if (ghJidMatch) {
      const jobId = ghJidMatch[1]
      // Try to infer board token from the hostname or company
      const hostname = (() => { try { return new URL(url).hostname.replace(/^www\./, '') } catch { return '' } })()
      // Look for a company record to find ats_board_token
      const companyRows = await db.execute(sql`
        SELECT ats_board_token FROM companies WHERE lower(name) = lower(${row.company_name}) LIMIT 1
      `) as unknown as { ats_board_token: string | null }[]
      const boardToken = companyRows[0]?.ats_board_token
      if (boardToken && jobId) {
        const resolvedUrl = `https://job-boards.greenhouse.io/${boardToken}/jobs/${jobId}`
        await db.execute(sql`UPDATE jobs SET direct_apply_url = ${resolvedUrl} WHERE id = ${row.id}::uuid`)
        results.push(`resolved gh_jid: ${row.company_name} → ${resolvedUrl}`)
        fixed++
      } else {
        results.push(`gh_jid unresolved (no board token): ${row.company_name} url=${url}`)
      }
      continue
    }

    results.push(`no-op: ${row.company_name} apply_url=${url?.slice(0, 60)}`)
  }

  // Fix 2: aggregator jobs with board-root direct_apply_url (no /jobs/ segment) → skipped
  const boardRootJobs = await db.execute(sql`
    SELECT id, company_name, direct_apply_url
    FROM jobs
    WHERE status = 'queued'
    AND source IN ('wwr','remoteok','remotive','himalayas')
    AND direct_apply_url IS NOT NULL
    AND direct_apply_url NOT LIKE '%/jobs/%'
  `) as unknown as { id: string; company_name: string; direct_apply_url: string }[]

  for (const row of boardRootJobs) {
    await db.execute(sql`UPDATE jobs SET status = 'no_direct_apply' WHERE id = ${row.id}::uuid`)
    results.push(`moved to no_direct_apply: ${row.company_name} (board root: ${row.direct_apply_url})`)
  }

  // Collect Ashby jobs from the table (any status) for adapter testing
  const ashbyJobs = await db.execute(sql`
    SELECT j.id, j.title, j.company_name, j.source, j.status,
           j.apply_url, j.direct_apply_url, js.fit_score, js.eligible_from_turkey
    FROM jobs j
    LEFT JOIN job_scores js ON js.job_id = j.id
    WHERE (j.source = 'ashby'
       OR j.direct_apply_url LIKE '%ashbyhq.com%'
       OR j.apply_url LIKE '%ashbyhq.com%')
    ORDER BY js.fit_score DESC NULLS LAST
    LIMIT 10
  `)

  return NextResponse.json({ ok: true, fixed, results, ashbyJobs })
}
