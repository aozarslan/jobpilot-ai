import { db } from '@/lib/db'
import { companies, jobs, job_scores, profile, logs, preferences } from '@/lib/db/schema'
import { eq } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { detectAndStripCanary } from '@/lib/jobs/canary'
import { classifyRemoteEligibility } from '@/lib/jobs/classify'
import { stripHtml } from '@/lib/utils'
import { scoreJob } from '@/lib/claude/score'
import { buildProfileText } from '@/lib/claude/profile'

const BLOCKED_DOMAINS = ['linkedin.com', 'kariyer.net', 'indeed.com', 'glassdoor.com']

// POST /api/jobs/manual — add a single job manually; session required
// Body: { url?: string, text?: string, company_name: string, location: string, title?: string }
// If url given, server fetches it. If fetch fails or domain is blocked, returns needs_paste=true.
// After saving, runs scoring immediately.
export async function POST(req: NextRequest) {
  const session = await getSession()
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => null)
  if (!body) return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })

  const { url, text, company_name, location, title } = body as {
    url?: string; text?: string; company_name?: string; location?: string; title?: string
  }

  if (!company_name?.trim()) return NextResponse.json({ error: 'company_name required' }, { status: 400 })
  if (!url?.trim() && !text?.trim()) return NextResponse.json({ error: 'url or text required' }, { status: 400 })

  // ── 1. Fetch URL if given ─────────────────────────────────────────────────
  let rawText = text ?? ''
  let applyUrl = url ?? ''

  if (url?.trim()) {
    let hostname = ''
    try { hostname = new URL(url).hostname.replace(/^www\./, '') } catch { /* ignore */ }

    if (BLOCKED_DOMAINS.some(d => hostname.endsWith(d))) {
      return NextResponse.json({
        needs_paste: true,
        reason: `${hostname} blocks server-side fetches — please paste the job text directly`,
      })
    }

    try {
      const r = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; JobPilot/1.0)' },
        signal: AbortSignal.timeout(10000),
      })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      const html = await r.text()
      rawText = stripHtml(html).slice(0, 20000)
    } catch (e) {
      return NextResponse.json({
        needs_paste: true,
        reason: `Could not fetch URL (${(e as Error).message}) — please paste the job text directly`,
      })
    }
  }

  if (!rawText.trim()) return NextResponse.json({ error: 'No job text found' }, { status: 400 })

  // ── 2. Canary check ───────────────────────────────────────────────────────
  const canary = detectAndStripCanary(rawText)

  // ── 3. Resolve or create company ──────────────────────────────────────────
  const normalizedCompany = company_name.trim()
  let [existingCompany] = await db.select({ id: companies.id, is_turkish: companies.is_turkish })
    .from(companies)
    .where(eq(companies.name, normalizedCompany))
    .limit(1)

  if (!existingCompany) {
    const [inserted] = await db.insert(companies).values({
      name: normalizedCompany,
      ats_type: 'manual',
      is_active: true,
    }).returning({ id: companies.id, is_turkish: companies.is_turkish })
    existingCompany = inserted
  }

  // ── 4. Infer title and apply URL from text if not provided ────────────────
  const inferredTitle = title?.trim()
    ?? rawText.split('\n').find(l => l.trim().length > 5 && l.trim().length < 120)?.trim()
    ?? 'Position'

  const emailMatch = rawText.match(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g)
  const applyEmail = emailMatch?.find(e => /recruit|career|hr|job|talent|hiring|apply/i.test(e)) ?? emailMatch?.[0] ?? null

  // ── 5. Insert job ─────────────────────────────────────────────────────────
  const remoteEligible = classifyRemoteEligibility(location?.trim() || null, 'manual')

  let jobId: string
  try {
    const [row] = await db.insert(jobs).values({
      company_id:     existingCompany.id,
      company_name:   normalizedCompany,
      title:          inferredTitle,
      location:       location?.trim() ?? '',
      remote_eligible: remoteEligible,
      description:    rawText,
      apply_url:      applyUrl || null,
      external_id:    `manual-${Date.now()}`,
      source:         'manual',
      posted_at:      new Date(),
      ai_canary:      canary.hasCanary || null,
      canary_snippet: canary.snippet,
      status:         'new',
    }).returning({ id: jobs.id })
    jobId = row.id
  } catch (e) {
    return NextResponse.json({ error: `Insert failed: ${(e as Error).message}` }, { status: 500 })
  }

  // ── 6. Score immediately ──────────────────────────────────────────────────
  let fitScore: number | null = null
  let eligible: string | null = null
  let scoreError: string | null = null

  if (process.env.ANTHROPIC_API_KEY) {
    try {
      const profileRows = await db.select().from(profile).limit(1)
      const prefsRows = await db.select({ blacklisted_companies: preferences.blacklisted_companies }).from(preferences).limit(1)

      if (profileRows[0]) {
        const profileText = buildProfileText(profileRows[0])
        const blacklist: string[] = prefsRows[0]?.blacklisted_companies ?? []

        if (!blacklist.some(b => normalizedCompany.toLowerCase().includes(b.toLowerCase()))) {
          const scored = await scoreJob(profileText, {
            title: inferredTitle,
            company_name: normalizedCompany,
            location: location?.trim() ?? '',
            description: rawText,
            remote_eligible: remoteEligible,
            ai_canary: canary.hasCanary || null,
            canary_snippet: canary.snippet,
          } as Parameters<typeof scoreJob>[1])

          fitScore = scored.fit_score
          eligible = scored.eligible_from_turkey

          await db.insert(job_scores).values({
            job_id: jobId,
            fit_score: scored.fit_score,
            eligible_from_turkey: scored.eligible_from_turkey,
            seniority_match: scored.seniority_match,
            matching_skills: scored.matching_skills,
            missing_skills: scored.missing_skills,
            red_flags: scored.red_flags,
            reason: scored.reason,
            tokens_used: scored.tokens_used,
          })

          const shouldQueue = scored.fit_score >= 50 && scored.eligible_from_turkey === 'yes'
          await db.update(jobs).set({ status: shouldQueue ? 'queued' : 'skipped' }).where(eq(jobs.id, jobId))

          await db.insert(logs).values({
            event_type: 'score', source: 'claude', status: 'success',
            message: `Manual job scored: ${inferredTitle} at ${normalizedCompany} → ${scored.fit_score}`,
            tokens_used: scored.tokens_used,
          })
        }
      }
    } catch (e) {
      scoreError = (e as Error).message
    }
  }

  return NextResponse.json({
    ok: true,
    jobId,
    company_name: normalizedCompany,
    title: inferredTitle,
    fit_score: fitScore,
    eligible_from_turkey: eligible,
    ai_canary: canary.hasCanary,
    canary_snippet: canary.snippet,
    apply_email: applyEmail,
    score_error: scoreError,
  })
}
