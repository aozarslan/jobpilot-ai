import { db } from '@/lib/db'
import { jobs, job_scores, companies, applications } from '@/lib/db/schema'
import { eq, sql, and } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'

// GET /api/cron/report — queue snapshot + stats (cron-secret only)
export async function GET(req: NextRequest) {
  const cronSecret = req.headers.get('x-cron-secret')
  if (cronSecret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const [top, statusCounts, aggNoUrl, smJobs, newCos, appCounts, scoreDistribution, preFilterStats, scoreByModel, top15Eligible, topSkipped, steuartLookup] = await Promise.all([
    // Top 20 queued
    db.select({
      title: jobs.title,
      company: jobs.company_name,
      source: jobs.source,
      score: job_scores.fit_score,
      seniority: job_scores.seniority_match,
      eligible: job_scores.eligible_from_turkey,
      apply_url: jobs.apply_url,
      direct_url: jobs.direct_apply_url,
    })
    .from(jobs)
    .leftJoin(job_scores, eq(job_scores.job_id, jobs.id))
    .where(eq(jobs.status, 'queued'))
    .orderBy(sql`${job_scores.fit_score} DESC NULLS LAST`)
    .limit(20),

    // Job status distribution
    db.select({ status: jobs.status, cnt: sql<number>`count(*)` })
      .from(jobs).groupBy(jobs.status),

    // Aggregator jobs in queue with no direct URL (should be 0)
    db.select({ cnt: sql<number>`count(*)` })
      .from(jobs)
      .where(and(
        eq(jobs.status, 'queued'),
        sql`${jobs.source} IN ('wwr','remoteok','remotive','himalayas')`,
        sql`${jobs.direct_apply_url} IS NULL`
      )),

    // Sticker Mule jobs + applications
    db.execute(sql`
      SELECT j.title, js.fit_score AS score, js.seniority_match AS seniority, j.status AS job_status,
             a.id AS app_id, a.status AS app_status, a.sent_at, a.created_at AS app_created
      FROM jobs j
      LEFT JOIN job_scores js ON js.job_id = j.id
      LEFT JOIN applications a ON a.job_id = j.id
      WHERE lower(j.company_name) LIKE '%sticker mule%'
    `),

    // Companies added in last 14 days
    db.select({ name: companies.name, ats_type: companies.ats_type, ats_board_token: companies.ats_board_token, created_at: companies.created_at })
      .from(companies)
      .where(sql`${companies.created_at} > NOW() - INTERVAL '14 days'`)
      .orderBy(companies.created_at),

    // Application status distribution
    db.select({ status: applications.status, cnt: sql<number>`count(*)` })
      .from(applications).groupBy(applications.status),

    // Score distribution histogram (10-point bands)
    db.execute(sql`
      SELECT
        (fit_score / 10) * 10 AS band_start,
        count(*) AS cnt
      FROM job_scores
      GROUP BY band_start
      ORDER BY band_start DESC
    `),

    // Pre-filter stats: how many 'new' jobs pass the current pre-filter
    db.execute(sql`
      SELECT
        count(*) AS total_new,
        count(*) FILTER (WHERE remote_eligible = true) AS remote_yes,
        count(*) FILTER (WHERE remote_eligible IS NULL) AS remote_unclear,
        count(*) FILTER (WHERE source IN ('greenhouse','lever','ashby','workable','smartrecruiters','recruitee','teamtailor')) AS ats_source,
        count(*) FILTER (WHERE source IN ('wwr','remoteok','remotive','himalayas')) AS agg_source
      FROM jobs
      WHERE status = 'new'
    `),

    // Score distribution by model (Haiku vs Sonnet)
    db.execute(sql`
      SELECT
        COALESCE(scored_by, 'haiku') AS model,
        (fit_score / 10) * 10 AS band,
        count(*) AS cnt
      FROM job_scores
      WHERE fit_score IS NOT NULL
      GROUP BY model, band
      ORDER BY model, band DESC
    `),

    // Top 15 eligible (yes/likely) queued jobs, one per company, with evidence
    db.execute(sql`
      SELECT DISTINCT ON (lower(j.company_name))
        j.id, j.title, j.company_name, j.location, j.apply_url, j.direct_apply_url,
        j.source, js.fit_score, js.eligible_from_turkey, js.seniority_match,
        js.reason, COALESCE(js.scored_by, 'haiku') AS scored_by,
        c.hires_emea_evidence
      FROM jobs j
      JOIN job_scores js ON js.job_id = j.id
      LEFT JOIN companies c ON lower(c.name) = lower(j.company_name)
      WHERE j.status = 'queued'
        AND js.eligible_from_turkey IN ('yes', 'likely')
      ORDER BY lower(j.company_name), js.fit_score DESC NULLS LAST
    `),

    // Top 20 skipped jobs by score (diagnostic — shows why gate keeps them out)
    db.execute(sql`
      SELECT j.title, j.company_name, j.location, js.fit_score, js.eligible_from_turkey,
             COALESCE(js.scored_by, 'haiku') AS scored_by, c.hires_emea, c.hires_emea_evidence
      FROM jobs j
      JOIN job_scores js ON js.job_id = j.id
      LEFT JOIN companies c ON lower(c.name) = lower(j.company_name)
      WHERE j.status = 'skipped'
        AND js.fit_score >= 60
      ORDER BY js.fit_score DESC NULLS LAST
      LIMIT 20
    `),

    // STEUART NUTRITION lookup
    db.execute(sql`
      SELECT j.id, j.title, j.company_name, j.location, j.source, j.status,
             j.apply_url, j.direct_apply_url, js.fit_score, js.eligible_from_turkey,
             COALESCE(js.scored_by, 'haiku') AS scored_by
      FROM jobs j
      LEFT JOIN job_scores js ON js.job_id = j.id
      WHERE lower(j.company_name) LIKE '%steuart%' OR lower(j.company_name) LIKE '%nutrition%'
      LIMIT 5
    `),
  ])

  return NextResponse.json({ top, statusCounts, aggNoUrl, smJobs, newCos, appCounts, scoreDistribution, preFilterStats, scoreByModel, top15Eligible, topSkipped, steuartLookup })
}
