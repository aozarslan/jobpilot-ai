/**
 * Remote eligibility classification and pre-filter for Turkish remote engineer job search.
 */

/**
 * Classify a job's remote eligibility based on location text and source.
 * Returns: true = yes (reachable from Turkey), false = no, null = unclear
 */
export function classifyRemoteEligibility(
  location: string | null,
  source: string
): boolean | null {
  const AGG_SOURCES = ['remotive', 'remoteok', 'himalayas', 'wwr']

  if (!location) {
    // Aggregate remote boards → assumed globally accessible
    return AGG_SOURCES.includes(source) ? true : null
  }

  const loc = location.toLowerCase().trim()

  // 1. Turkey / EMEA / global → YES (highest priority — overrides all below)
  if (/\b(turkey|türkiye|istanbul|ankara|izmir)\b/.test(loc)) return true
  if (/\b(worldwide|anywhere|global|emea)\b/.test(loc)) return true
  if (/remote.*(europe|emea|global|worldwide|anywhere)/i.test(loc)) return true
  if (/(europe|emea|global|worldwide|anywhere).*remote/i.test(loc)) return true

  // 2. Standalone "Remote" / "WFH" (no country qualifier) → YES
  if (/^(remote|work from home|wfh)$/i.test(loc)) return true
  if (/^remote[,\s]*(any|international|open to|full)/i.test(loc)) return true

  // 3. Multi-word restrictive phrases → NO
  if (
    /\bnorth america\b/i.test(loc) ||
    /\bus[/\s]*canada\b/i.test(loc) ||
    /\bamericas\b/i.test(loc) ||
    /\blatam\b/i.test(loc) ||
    /\bapac\b/i.test(loc) ||
    /must reside in/i.test(loc)
  ) return false

  // 4. Single-country qualifier → NO
  const COUNTRY_NO =
    /\b(united states?|usa?\b|us remote|canada|australia|united kingdom|uk\b|germany|france|netherlands|spain|poland|portugal|sweden|norway|denmark|finland|belgium|switzerland|austria|ireland|italy|india|singapore|brazil|mexico|israel|czechia|czech republic|hungary|romania|bulgaria|croatia|latvia|lithuania|estonia|south korea|japan|china)\b/i
  if (COUNTRY_NO.test(loc)) return false

  // 5. Specific onsite location (City, State/Country) with no remote mention → NO
  if (!/remote|wfh|work from home/i.test(loc) && /[,;]/.test(loc)) return false

  return null // unclear
}

/** Aggregator sources where posted_at is often the original posting date (unreliable) */
const AGGREGATOR_SOURCES = new Set(['remotive', 'remoteok', 'himalayas', 'wwr'])

/**
 * Pre-filter: must pass ALL criteria before being eligible for AI scoring.
 * Returns true if the job should be scored.
 */
export function passesPreFilter(job: {
  title: string
  remote_eligible: boolean | null
  posted_at: Date | null
  first_seen_at?: Date | null  // reliable: when we first ingested this job
  source?: string              // used to pick the right date for aggregators
}): boolean {
  const t = job.title.toLowerCase()

  // 1. remote_eligible must not be explicitly no
  if (job.remote_eligible === false) return false

  // 2. Must be an engineering/technical role
  const ENGINEERING_RE =
    /\b(software|engineer|developer|programmer|devops|sre|site reliability|platform|backend|back.?end|front.?end|full.?stack|fullstack|mobile|ios|android|infrastructure|cloud|data engineer|ml engineer|machine learning|ai engineer|computer vision|nlp|security engineer|embedded)\b/i
  if (!ENGINEERING_RE.test(t)) return false

  // 3a. Must have a software/digital signal (exclude mechanical, electrical, civil, etc.)
  const SOFTWARE_SIGNAL_RE =
    /\b(software|backend|back.?end|full.?stack|fullstack|frontend|front.?end|web|platform|ml|machine learning|ai\b|data engineer|developer|programmer|sde|devops|sre|cloud|infrastructure|security engineer|nlp|computer vision|embedded)\b/i
  if (!SOFTWARE_SIGNAL_RE.test(t)) return false

  // 3b. Exclude non-software engineering and non-engineering roles
  const NON_ENG_RE =
    /\b(mechanical engineer|electrical engineer|civil engineer|hardware engineer|documentation engineer|technical writer|ios engineer|android engineer|mobile engineer|qa engineer|quality assurance|test engineer|sales engineer|solutions engineer|solutions consultant|customer engineer|support engineer|account executive|account manager|marketing|designer\b|product manager|product owner|customer success|customer support|recruiter|talent acquisition|legal|finance|accounting|hr\b|people ops|content|copywriter|business analyst)\b/i
  if (NON_ENG_RE.test(t)) return false

  // 4. Exclude too-senior roles (keep Junior, Mid, Senior as stretch)
  const TOO_SENIOR_RE =
    /\b(staff\b|principal\b|lead\b|head of|director|vp\b|vice president|manager\b|chief\b|architect\b)\b/i
  if (TOO_SENIOR_RE.test(t)) return false

  // 4c. Title-level US geographic restriction signals
  const GEO_TITLE_RE = /\b(west coast|east coast|us[- ]?based|usa[- ]?only|north america[- ]?only)\b/i
  if (GEO_TITLE_RE.test(t)) return false

  // 5. Date freshness check:
  //    For aggregator sources, posted_at is the original listing date (often stale).
  //    Use first_seen_at (when we ingested it) as the reliable proxy for aggregators.
  //    For ATS sources (greenhouse/lever/ashby), posted_at is accurate — use it.
  const isAggregator = AGGREGATOR_SOURCES.has(job.source ?? '')
  const dateToCheck = isAggregator
    ? (job.first_seen_at ?? job.posted_at)   // prefer first_seen_at for aggregators
    : job.posted_at                           // use posted_at for ATS sources

  if (dateToCheck) {
    const cutoff = new Date()
    cutoff.setDate(cutoff.getDate() - 30)
    if (dateToCheck < cutoff) return false
  }

  return true
}

/**
 * Pre-filter priority score for ordering:
 * Higher = should be scored first.
 * remote=yes + newest → highest
 */
export function preFilterPriority(remote_eligible: boolean | null, posted_at: Date | null): number {
  const remoteScore = remote_eligible === true ? 2 : 1  // yes=2, unclear=1
  const ageMs = posted_at ? posted_at.getTime() : 0
  return remoteScore * 1e13 + ageMs
}

/**
 * Check whether a job's title or description signals a US/specific-country-only requirement.
 * Used as a post-ingest gate and for backfilling existing queued jobs.
 * Returns true = job is geo-restricted (Turkey cannot apply).
 */
export function hasGeoRestriction(title: string, description: string): boolean {
  const titleL = title.toLowerCase()
  const descL  = description.toLowerCase()

  // Title-level signals (already in passesPreFilter, but repeated here for standalone use)
  if (/\b(west coast|east coast|us[- ]?based|usa[- ]?only|north america[- ]?only)\b/.test(titleL)) return true

  // Description-level strong signals
  const text = descL

  // Work authorization requirement (US-centric hiring)
  if (/\bauthorized? to work in the (us\b|united states)\b/.test(text)) return true
  if (/\bus work authori[zs]ation\b/.test(text)) return true
  if (/\beligible to work in the (us\b|united states)\b/.test(text)) return true
  if (/\blegal(ly)? (authorized?|eligible) to work in the (us\b|united states)\b/.test(text)) return true

  // Explicit location restriction
  if (/\bmust (be |reside )?(located |based )?in (the )?(us\b|usa\b|united states|california|new york|texas|seattle|san francisco|bay area|boston|chicago|austin|los angeles)\b/.test(text)) return true
  if (/\bwest coast (hours?|time zone|timezone|tz|based|only|required|preferred)\b/.test(text)) return true
  if (/\beast coast (hours?|time zone|timezone|tz|based|only|required|preferred)\b/.test(text)) return true

  // Timezone overlap required
  if (/\b(pst|pt|pacific time|est|et|eastern time|cst|ct|central time)[,\s]+(required|mandatory|must)\b/.test(text)) return true
  if (/\b(pst|pt|pacific time|est|et|eastern time|cst|ct|central time) overlap (is )?(required|mandatory|must)\b/.test(text)) return true
  if (/\boverlappin?g (hours?|time) with (pst|pt|pacific|est|eastern|cst|central)\b/.test(text)) return true

  // Aggregator geo-lock signals
  if (/\bgeo.?locked?\b/i.test(text)) return true
  if (/\bcanada only\b|\bcanadian (residents?|citizens?|applicants?)\b/.test(text)) return true
  if (/\bonly (hiring|accepting|considering) (candidates? )?(from|in|based in) (usa?|united states|canada|australia)\b/i.test(text)) return true
  if (/\b(candidates?|applicants?) must be (based|located|resident) in (usa?|united states|canada|australia|uk)\b/i.test(text)) return true

  return false
}
