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

/**
 * Returns true when the URL points to a *specific* job posting, not just the
 * company's ATS board homepage.  Board-only URLs (e.g. apply.workable.com/fin,
 * jobs.lever.co/company, boards.greenhouse.io/company) must not be stored as
 * direct_apply_url — they open the full jobs list, not this particular job.
 *
 * Minimum path-segment thresholds per ATS:
 *   workable:        /company/j/shortcode   → ≥3 segments
 *   lever:           /company/uuid          → ≥2 segments
 *   greenhouse:      /company/jobs/id       → ≥3 segments
 *   ashby:           /company/jobid         → ≥2 segments
 *   smartrecruiters: /company/jobid         → ≥2 segments
 */
export function isSpecificJobUrl(url: string, atsSource: string): boolean {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean)
    switch (atsSource) {
      case 'workable':        return parts.length >= 3
      case 'lever':           return parts.length >= 2
      case 'greenhouse':      return parts.length >= 3
      case 'ashby':           return parts.length >= 2
      case 'smartrecruiters': return parts.length >= 2
      default:                return true
    }
  } catch { return false }
}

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

/** Known third-party aggregator board tokens that host jobs for multiple companies. */
const KNOWN_AGGREGATOR_BOARD_TOKENS = new Set([
  'remotewoman', 'climatebase', 'diverse-recruiters', 'jobs-for-humanity',
  'disabledperson', 'include', 'techforgood', 'mypath', 'ycombinator',
])

/** Extract the ATS board token (first path segment) from a job board URL. */
function extractBoardToken(url: string): string | null {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean)
    return parts[0]?.toLowerCase() ?? null
  } catch { return null }
}

/**
 * Returns true if the ATS board URL's token plausibly belongs to the given company.
 * Rejects known aggregator board tokens and tokens that share no words with the company name.
 */
export function boardTokenMatchesCompany(url: string, companyName: string): boolean {
  const token = extractBoardToken(url)
  if (!token) return true // can't determine, assume ok

  // Known aggregator board tokens always belong to a third party
  if (KNOWN_AGGREGATOR_BOARD_TOKENS.has(token)) return false

  const normToken   = token.replace(/[^a-z0-9]/g, '')
  const normCompany = companyName.toLowerCase().replace(/[^a-z0-9]/g, '')

  // Direct containment (handles platformsh ↔ platform.sh, ashbyhq ↔ ashby, etc.)
  if (normToken.length >= 4 && (normToken.includes(normCompany.slice(0, 8)) || normCompany.includes(normToken.slice(0, 8)))) {
    return true
  }

  // Word-level match: any significant word (≥ 4 chars) from company name appears in token
  const words = companyName.toLowerCase().split(/[\s\-\.\/]+/).filter(w => w.length >= 4)
  return words.some(w => {
    const wn = w.replace(/[^a-z0-9]/g, '')
    return normToken.includes(wn) || wn.includes(normToken)
  })
}

/**
 * Normalize a job title for comparison: lowercase, strip seniority prefixes, remove punctuation.
 */
function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/\b(senior|sr\.?|junior|jr\.?|staff|principal|lead|head of|mid[\-\s]?level)\b/g, '')
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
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

  // Pre-fetch one ATS-source apply URL per company+title (from direct non-aggregator, non-manual jobs)
  // Key: "company_name_lower|normalized_title" — ensures case (a2) only matches same-title jobs,
  // never a different job at the same company (which would redirect the user to the wrong form).
  const atsJobRows = await db
    .select({ company_name: jobs.company_name, apply_url: jobs.apply_url, title: jobs.title })
    .from(jobs)
    .where(not(inArray(jobs.source, [...AGGREGATOR_SOURCES, 'manual'])))
  const atsByCompanyTitle = new Map<string, string>()
  for (const j of atsJobRows) {
    if (j.apply_url) {
      const key = `${j.company_name.toLowerCase().trim()}|${normalizeTitle(j.title)}`
      atsByCompanyTitle.set(key, j.apply_url)
    }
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

    // ── (b) apply_url is a known ATS domain — verify board token belongs to company ──
    // Also require a specific-job URL (enough path segments), not just the board homepage.
    const atsSource = job.apply_url ? detectAtsSource(job.apply_url) : null
    if (
      atsSource &&
      boardTokenMatchesCompany(job.apply_url!, job.company_name) &&
      isSpecificJobUrl(job.apply_url!, atsSource)
    ) {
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

    // ── (a2) Identical job (same company + normalized title) in our ATS DB ───
    // Only matches same title to avoid linking to a different job's form.
    // Also validates the board token belongs to the company (not an aggregator board).
    const a2Key = `${companyKey}|${normalizeTitle(job.title)}`
    const existingUrl = atsByCompanyTitle.get(a2Key)
    if (existingUrl && boardTokenMatchesCompany(existingUrl, job.company_name)) {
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
