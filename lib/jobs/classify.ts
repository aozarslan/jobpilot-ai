/**
 * Remote eligibility classification and pre-filter for Turkish remote engineer job search.
 */

/**
 * Classify a job's remote eligibility based on location text and source.
 * Returns: true = yes (reachable from Turkey), false = no, null = unclear
 *
 * KEY RULE: Standalone "Remote" is NOT automatically eligible.
 * A US-HQ company posting "Remote" usually means US-only unless they explicitly state
 * EMEA/worldwide/international hiring. Explicit evidence required for "yes".
 */
export function classifyRemoteEligibility(
  location: string | null,
  source: string
): boolean | null {
  const AGG_SOURCES = ['remotive', 'remoteok', 'himalayas', 'wwr']

  if (!location) {
    // Aggregate remote boards with no location → assumed globally accessible
    return AGG_SOURCES.includes(source) ? true : null
  }

  const loc = location.toLowerCase().trim()

  // 1. Turkey / EMEA / explicit global → YES (highest priority)
  if (/\b(turkey|türkiye|istanbul|ankara|izmir)\b/.test(loc)) return true
  if (/\b(worldwide|anywhere|global|emea)\b/.test(loc)) return true
  if (/remote.*(europe|emea|global|worldwide|anywhere)/i.test(loc)) return true
  if (/(europe|emea|global|worldwide|anywhere).*remote/i.test(loc)) return true
  if (/remote[,\s]*(open to|international|any country)/i.test(loc)) return true

  // 2. Multi-word restrictive phrases → NO
  if (
    /\bnorth america\b/i.test(loc) ||
    /\bus[/\s]*canada\b/i.test(loc) ||
    /\bamericas\b/i.test(loc) ||
    /\blatam\b/i.test(loc) ||
    /\bapac\b/i.test(loc) ||
    /must reside in/i.test(loc)
  ) return false

  // 3. Single-country / region qualifier → NO
  const COUNTRY_NO =
    /\b(united states?|usa?\b|us remote|canada|australia|united kingdom|uk\b|germany|france|netherlands|spain|poland|portugal|sweden|norway|denmark|finland|belgium|switzerland|austria|ireland|italy|india|singapore|brazil|mexico|colombia|argentina|chile|peru|israel|czechia|czech republic|hungary|romania|bulgaria|croatia|latvia|lithuania|estonia|south korea|japan|china)\b/i
  if (COUNTRY_NO.test(loc)) return false

  // 4. Standalone "Remote" / "WFH" without geographic qualifier → UNCLEAR
  //    Do NOT assume global: US companies routinely post "Remote" meaning US-only.
  //    Explicit EMEA/worldwide mention is required for "yes".
  if (/^(remote|work from home|wfh)$/i.test(loc)) return null
  if (/^remote[,\s]+[a-z]/i.test(loc) && !/international|open|any|global|worldwide|emea|europe/i.test(loc)) return null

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

  // 3b. Exclude non-engineering and non-SWE roles
  const NON_ENG_RE =
    /\b(mechanical engineer|electrical engineer|civil engineer|hardware engineer|documentation engineer|technical writer|ios engineer|android engineer|mobile engineer|qa engineer|quality assurance|test engineer|sales engineer|solutions engineer|solutions consultant|customer engineer|support engineer|account executive|account manager|marketing|designer\b|product manager|product owner|customer success|customer support|recruiter|talent acquisition|legal|finance|accounting|hr\b|people ops|content\b|copywriter|business analyst|developer relations?|developer advocate|devrel\b|developer experience|design engineer|ai tutor|data[- ]label(?:ing|l?er?)|annotation engineer|annotator|forward[- ]?deployed|rlhf trainer?)\b/i
  if (NON_ENG_RE.test(t)) return false

  // 4. Exclude too-senior roles
  const TOO_SENIOR_RE =
    /\b(staff\b|principal\b|lead\b|head of|director|vp\b|vice president|manager\b|chief\b|architect\b)\b/i
  if (TOO_SENIOR_RE.test(t)) return false

  // 5. Title-level geographic restriction → not eligible from Turkey
  //    Any region word that excludes Turkey makes the job ineligible.
  const GEO_TITLE_RE =
    /\b(west coast|east coast|us[- ]?based|usa[- ]?only|north america[- ]?only|\buk\b|\busa\b|united kingdom|canada[- ]?only|australia[- ]?only|latam|apac|colombia|brazil|mexico|argentina|chile|india[- ]?only)\b/i
  if (GEO_TITLE_RE.test(t)) return false

  // 6. Date freshness check:
  //    Aggregator sources: use first_seen_at (reliable ingest date)
  //    ATS sources: use posted_at
  const isAggregator = AGGREGATOR_SOURCES.has(job.source ?? '')
  const dateToCheck = isAggregator
    ? (job.first_seen_at ?? job.posted_at)
    : job.posted_at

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
 */
export function hasGeoRestriction(title: string, description: string): boolean {
  const titleL = title.toLowerCase()
  const descL  = description.toLowerCase()

  if (/\b(west coast|east coast|us[- ]?based|usa[- ]?only|north america[- ]?only)\b/.test(titleL)) return true

  const text = descL

  if (/\bauthorized? to work in the (us\b|united states)\b/.test(text)) return true
  if (/\bus work authori[zs]ation\b/.test(text)) return true
  if (/\beligible to work in the (us\b|united states)\b/.test(text)) return true
  if (/\blegal(ly)? (authorized?|eligible) to work in the (us\b|united states)\b/.test(text)) return true

  if (/\bmust (be |reside )?(located |based )?in (the )?(us\b|usa\b|united states|california|new york|texas|seattle|san francisco|bay area|boston|chicago|austin|los angeles)\b/.test(text)) return true
  if (/\bwest coast (hours?|time zone|timezone|tz|based|only|required|preferred)\b/.test(text)) return true
  if (/\beast coast (hours?|time zone|timezone|tz|based|only|required|preferred)\b/.test(text)) return true

  if (/\b(pst|pt|pacific time|est|et|eastern time|cst|ct|central time)[,\s]+(required|mandatory|must)\b/.test(text)) return true
  if (/\b(pst|pt|pacific time|est|et|eastern time|cst|ct|central time) overlap (is )?(required|mandatory|must)\b/.test(text)) return true
  if (/\boverlappin?g (hours?|time) with (pst|pt|pacific|est|eastern|cst|central)\b/.test(text)) return true

  if (/\bgeo.?locked?\b/i.test(text)) return true
  if (/\bcanada only\b|\bcanadian (residents?|citizens?|applicants?)\b/.test(text)) return true
  if (/\bonly (hiring|accepting|considering) (candidates? )?(from|in|based in) (usa?|united states|canada|australia)\b/i.test(text)) return true
  if (/\b(candidates?|applicants?) must be (based|located|resident) in (usa?|united states|canada|australia|uk)\b/i.test(text)) return true

  return false
}
