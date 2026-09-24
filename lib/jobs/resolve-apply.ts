/**
 * Direct apply URL resolution for aggregator-sourced jobs.
 *
 * Aggregators (WWR, RemoteOK, Remotive, Himalayas) list jobs from many companies
 * but their own apply links either require a paid membership (WWR) or may be
 * geo-locked without accurate metadata. We must resolve a DIRECT apply path:
 *   (b) apply_url is already a known ATS domain OR a non-aggregator company URL
 *   (a) the company has an ATS board in our companies table
 *   (a2) we already have an ATS job for this company in the jobs table
 *   (c) a career/apply email is found in the job description
 * If none found: status → 'no_direct_apply' (not scored, not drafted).
 */
import { jobs, companies } from '../db/schema'
import { inArray, isNull, eq, not, and } from 'drizzle-orm'
import { archiveIneligibleApplications } from './archive'

export const AGGREGATOR_SOURCES = ['wwr', 'remoteok', 'remotive', 'himalayas']

// ATS hostname → source name
const ATS_DOMAIN_PATTERNS: [RegExp, string][] = [
  [/\bgreenhouse\.io\b/,         'greenhouse'],
  [/\blever\.co\b/,              'lever'],
  [/\bashbyhq\.com\b/,           'ashby'],
  [/\bashby\.io\b/,              'ashby'],
  [/\bworkable\.com\b/,          'workable'],
  [/\bsmartrecruiters\.com\b/,   'smartrecruiters'],
  [/\brecruitee\.com\b/,         'recruitee'],
  [/\bteamtailor\.com\b/,        'teamtailor'],
  [/\bbamboohr\.com\b/,          'bamboohr'],
  [/\bjobvite\.com\b/,           'jobvite'],
  [/\bicims\.com\b/,             'icims'],
  [/\bpinpoint\.com\b/,          'pinpoint'],
  [/\bjazzhr\.com\b/,            'jazzhr'],
  [/\bapply\.workable\.com\b/,   'workable'],
  [/\bjobs\.lever\.co\b/,        'lever'],
  [/\bboards\.greenhouse\.io\b/, 'greenhouse'],
  [/\bjobs\.ashbyhq\.com\b/,     'ashby'],
]

const AGGREGATOR_HOSTS = [
  'weworkremotely.com',
  'remoteok.com',
  'remotive.io',
  'remotive.com',
  'himalayas.app',
]

/** Returns the ATS source name if this URL is a known ATS domain, else null. */
export function detectAtsSource(url: string): string | null {
  try {
    const host = new URL(url).hostname.toLowerCase()
    for (const [re, name] of ATS_DOMAIN_PATTERNS) {
      if (re.test(host)) return name
    }
    return null
  } catch { return null }
}

/** Returns true if the URL belongs to an aggregator site (not a direct apply URL). */
export function isAggregatorUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return AGGREGATOR_HOSTS.some(h => host.includes(h))
  } catch { return false }
}

/**
 * Canonical apply URL for a job.
 * - ATS-source jobs: apply_url is already a direct ATS link → return apply_url
 * - Aggregator jobs: return direct_apply_url (may be null if unresolved)
 */
export function canonicalApplyUrl(job: {
  source: string
  apply_url: string | null
  direct_apply_url: string | null
}): string | null {
  if (!AGGREGATOR_SOURCES.includes(job.source)) return job.apply_url
  return job.direct_apply_url
}

/** Construct the ATS board URL from a companies-table record. */
export function atsBoardUrl(ats_type: string, ats_board_token: string): string | null {
  switch (ats_type) {
    case 'greenhouse':      return `https://boards.greenhouse.io/${ats_board_token}`
    case 'lever':           return `https://jobs.lever.co/${ats_board_token}`
    case 'ashby':           return `https://jobs.ashbyhq.com/${ats_board_token}`
    case 'workable':        return `https://apply.workable.com/${ats_board_token}`
    case 'smartrecruiters': return `https://jobs.smartrecruiters.com/${ats_board_token}`
    case 'recruitee':       return `https://careers.${ats_board_token}.com`
    default:                return null
  }
}

/**
 * Batch-resolve direct apply URLs for all unresolved aggregator jobs.
 * Processes all jobs where source ∈ AGGREGATOR_SOURCES, status ∈ ['new','queued'],
 * and direct_apply_url IS NULL.
 *
 * Sets direct_apply_url + direct_apply_source for resolved jobs.
 * Sets status='no_direct_apply' for unresolved jobs.
 * Sets status='skipped' + remote_eligible=false for geo-locked jobs, archives drafts.
 *
 * @param db  Any Drizzle db instance (supports both @/lib/db and scripts)
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function resolveAggregatorApplyUrls(db: any): Promise<{
  resolved: number
  noApply: number
  geoSkipped: number
}> {
  // All unresolved aggregator jobs in active statuses
  const pending = await db
    .select({
      id:           jobs.id,
      company_name: jobs.company_name,
      title:        jobs.title,
      apply_url:    jobs.apply_url,
      description:  jobs.description,
      source:       jobs.source,
    })
    .from(jobs)
    .where(and(
      inArray(jobs.source, AGGREGATOR_SOURCES),
      inArray(jobs.status, ['new', 'queued']),
      isNull(jobs.direct_apply_url),
    ))

  if (!pending.length) return { resolved: 0, noApply: 0, geoSkipped: 0 }

  // Pre-fetch companies with ATS board tokens → board URL
  const companyRows = await db
    .select({ name: companies.name, ats_type: companies.ats_type, ats_board_token: companies.ats_board_token })
    .from(companies)
    .where(not(isNull(companies.ats_board_token)))
  const companyBoardUrlMap = new Map<string, { url: string; source: string }>()
  for (const c of companyRows) {
    const url = atsBoardUrl(c.ats_type, c.ats_board_token!)
    if (url) companyBoardUrlMap.set(c.name.toLowerCase().trim(), { url, source: c.ats_type })
  }

  // Pre-fetch one ATS-source apply URL per company (from direct non-aggregator, non-manual jobs)
  const atsJobRows = await db
    .select({ company_name: jobs.company_name, apply_url: jobs.apply_url })
    .from(jobs)
    .where(not(inArray(jobs.source, [...AGGREGATOR_SOURCES, 'manual'])))
  const atsByCompany = new Map<string, string>()
  for (const j of atsJobRows) {
    if (j.apply_url) atsByCompany.set(j.company_name.toLowerCase().trim(), j.apply_url)
  }

  let resolved  = 0
  let noApply   = 0
  let geoSkipped = 0
  const geoSkippedIds: string[] = []

  for (const job of pending) {
    const desc       = job.description ?? ''
    const companyKey = job.company_name.toLowerCase().trim()

    // ── Geo-lock detection (especially for WWR GeoLocked listings) ───────────
    if (isGeoLocked(desc)) {
      await db.update(jobs)
        .set({ status: 'skipped', remote_eligible: false })
        .where(eq(jobs.id, job.id))
      geoSkippedIds.push(job.id)
      geoSkipped++
      continue
    }

    // ── (b) apply_url is a known ATS domain ──────────────────────────────────
    const atsSource = job.apply_url ? detectAtsSource(job.apply_url) : null
    if (atsSource) {
      await db.update(jobs)
        .set({ direct_apply_url: job.apply_url, direct_apply_source: atsSource })
        .where(eq(jobs.id, job.id))
      resolved++
      continue
    }

    // ── (b2) apply_url is a non-aggregator company URL ───────────────────────
    if (job.apply_url && !isAggregatorUrl(job.apply_url)) {
      await db.update(jobs)
        .set({ direct_apply_url: job.apply_url, direct_apply_source: 'careers_page' })
        .where(eq(jobs.id, job.id))
      resolved++
      continue
    }

    // ── (a) Company has ATS board in our companies table ─────────────────────
    const board = companyBoardUrlMap.get(companyKey)
    if (board) {
      await db.update(jobs)
        .set({ direct_apply_url: board.url, direct_apply_source: board.source })
        .where(eq(jobs.id, job.id))
      resolved++
      continue
    }

    // ── (a2) Existing ATS job at this company in our DB ──────────────────────
    const existingUrl = atsByCompany.get(companyKey)
    if (existingUrl) {
      const src = detectAtsSource(existingUrl) ?? 'ats_existing'
      await db.update(jobs)
        .set({ direct_apply_url: existingUrl, direct_apply_source: src })
        .where(eq(jobs.id, job.id))
      resolved++
      continue
    }

    // ── (c) Career/apply email in description ────────────────────────────────
    const emailMatch = desc.match(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g)
    const careerEmail = emailMatch?.find((e: string) => /recruit|career|hr|job|talent|hiring|apply/i.test(e)) ?? null
    if (careerEmail) {
      await db.update(jobs)
        .set({ direct_apply_url: `mailto:${careerEmail}`, direct_apply_source: 'email' })
        .where(eq(jobs.id, job.id))
      resolved++
      continue
    }

    // ── No direct apply path found ───────────────────────────────────────────
    await db.update(jobs).set({ status: 'no_direct_apply' }).where(eq(jobs.id, job.id))
    noApply++
  }

  if (geoSkippedIds.length) {
    await archiveIneligibleApplications(db, geoSkippedIds)
  }

  return { resolved, noApply, geoSkipped }
}

/**
 * Detect whether a job description signals a geo-lock to countries outside Turkey.
 * Specifically targeting patterns common in WWR and other aggregator descriptions.
 */
function isGeoLocked(description: string): boolean {
  const t = description.toLowerCase()
  // Explicit aggregator geo-lock label
  if (/\bgeo.?locked?\b/i.test(t)) return true
  // "Only hiring/accepting/considering from [non-eligible country]"
  if (/\bonly (hiring|accepting|considering|looking for) (candidates? )?(from|in|based in)\b/.test(t) &&
      /\b(usa?|united states|canada|australia|uk|united kingdom)\b/.test(t)) return true
  // "Candidates must be in/based in [non-eligible country]"
  if (/\b(candidates?|applicants?) must be (in|based in|located in|resident(s)? (of|in))\b/.test(t) &&
      /\b(usa?|united states|canada|australia|uk|united kingdom)\b/.test(t)) return true
  // Canada-specific
  if (/\bcanada only\b|\bcanadian (residents?|citizens?|applicants?)\b/.test(t)) return true
  return false
}
