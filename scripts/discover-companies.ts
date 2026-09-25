/**
 * Company discovery script.
 * Checks ATS boards for ~300 candidate companies, verifies they have recent
 * EMEA/worldwide/remote jobs, and outputs verified companies as JSON.
 *
 * Run: npx tsx --env-file=.env.local scripts/discover-companies.ts
 * Output: verified_companies.json (paste into /api/internal/bulk-add-companies)
 *
 * Does NOT require DB access — pure HTTP checks only.
 */

const EMEA_RE = /\b(remote|emea|europe|european|worldwide|global|anywhere|international|turkey|türkiye|utc[+-]?\d|eor|employer of record)\b/i
const RECENCY_DAYS = 90
const TIMEOUT_MS = 6000

interface Candidate {
  name: string
  ats_type: 'greenhouse' | 'lever' | 'ashby' | 'workable' | 'recruitee' | 'teamtailor'
  token: string
  domain?: string
  country?: string
}

interface VerifiedCompany {
  name: string; ats_type: string; ats_board_token: string
  domain?: string; country?: string
  verified_job_count: number; sample_job: string
}

const cutoff = new Date(Date.now() - RECENCY_DAYS * 24 * 60 * 60 * 1000)

async function fetchWithTimeout(url: string): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; JobPilot/1.0)' },
    })
    return res
  } finally {
    clearTimeout(timer)
  }
}

function isRecentEMEA(date: string | null | undefined, location: string | null | undefined): boolean {
  const loc = (location ?? '').toLowerCase()
  if (!EMEA_RE.test(loc)) return false
  if (!date) return true  // no date = assume recent
  try {
    return new Date(date) >= cutoff
  } catch {
    return true
  }
}

async function checkGreenhouse(token: string): Promise<{ count: number; sample: string }> {
  const res = await fetchWithTimeout(`https://boards-api.greenhouse.io/v1/boards/${token}/jobs`)
  if (!res.ok) return { count: 0, sample: '' }
  const data = await res.json()
  const jobs = (data.jobs ?? []) as { title: string; location?: { name?: string }; updated_at?: string }[]
  const valid = jobs.filter(j => isRecentEMEA(j.updated_at, j.location?.name ?? ''))
  return { count: valid.length, sample: valid[0]?.title ?? '' }
}

async function checkLever(token: string): Promise<{ count: number; sample: string }> {
  const res = await fetchWithTimeout(`https://api.lever.co/v0/postings/${token}?mode=json&limit=200`)
  if (!res.ok) return { count: 0, sample: '' }
  const jobs = (await res.json()) as { text: string; categories?: { location?: string }; createdAt?: number }[]
  const valid = jobs.filter(j => {
    const date = j.createdAt ? new Date(j.createdAt) : null
    return isRecentEMEA(date?.toISOString() ?? null, j.categories?.location ?? '')
  })
  return { count: valid.length, sample: valid[0]?.text ?? '' }
}

async function checkAshby(token: string): Promise<{ count: number; sample: string }> {
  const res = await fetchWithTimeout(`https://api.ashbyhq.com/posting-api/job-board/${token}`)
  if (!res.ok) return { count: 0, sample: '' }
  const data = await res.json()
  const jobs = (data.jobPostings ?? []) as { title: string; locationName?: string; publishedDate?: string }[]
  const valid = jobs.filter(j => isRecentEMEA(j.publishedDate, j.locationName ?? ''))
  return { count: valid.length, sample: valid[0]?.title ?? '' }
}

async function checkWorkable(token: string): Promise<{ count: number; sample: string }> {
  const res = await fetchWithTimeout(`https://apply.workable.com/api/v3/accounts/${token}/jobs?details=true&limit=50`)
  if (!res.ok) return { count: 0, sample: '' }
  const data = await res.json()
  const jobs = (data.results ?? []) as { title: string; location?: { country?: string; city?: string } | string; created_at?: string }[]
  const valid = jobs.filter(j => {
    const loc = typeof j.location === 'string' ? j.location : `${j.location?.country ?? ''} ${j.location?.city ?? ''}`
    return isRecentEMEA(j.created_at, loc)
  })
  return { count: valid.length, sample: valid[0]?.title ?? '' }
}

async function checkCandidate(c: Candidate): Promise<VerifiedCompany | null> {
  try {
    let result: { count: number; sample: string }
    switch (c.ats_type) {
      case 'greenhouse':  result = await checkGreenhouse(c.token); break
      case 'lever':       result = await checkLever(c.token); break
      case 'ashby':       result = await checkAshby(c.token); break
      case 'workable':    result = await checkWorkable(c.token); break
      default:            return null
    }
    if (result.count === 0) return null
    return {
      name: c.name, ats_type: c.ats_type, ats_board_token: c.token,
      domain: c.domain, country: c.country ?? 'US',
      verified_job_count: result.count, sample_job: result.sample,
    }
  } catch {
    return null
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// CANDIDATE LIST — ~300 companies not yet in the DB (or unverified)
// ═══════════════════════════════════════════════════════════════════════════
const CANDIDATES: Candidate[] = [
  // ─ AI / LLM infra ─────────────────────────────────────────────────────
  { name: 'Together AI',        ats_type: 'greenhouse', token: 'togetherai' },
  { name: 'Groq',               ats_type: 'greenhouse', token: 'groq' },
  { name: 'Replicate',          ats_type: 'ashby',      token: 'replicate' },
  { name: 'Modal',              ats_type: 'ashby',      token: 'modal-labs' },
  { name: 'Baseten',            ats_type: 'greenhouse', token: 'baseten' },
  { name: 'Anyscale',           ats_type: 'greenhouse', token: 'anyscale' },
  { name: 'Arize AI',           ats_type: 'lever',      token: 'arizeai' },
  { name: 'Helicone',           ats_type: 'ashby',      token: 'helicone' },
  { name: 'Braintrust',         ats_type: 'ashby',      token: 'braintrustdata' },
  { name: 'LlamaIndex',         ats_type: 'greenhouse', token: 'llamaindex' },
  { name: 'Letta',              ats_type: 'ashby',      token: 'letta' },
  { name: 'ElevenLabs',         ats_type: 'greenhouse', token: 'elevenlabs' },
  { name: 'Perplexity',         ats_type: 'greenhouse', token: 'perplexity-ai' },
  { name: 'Cerebras',           ats_type: 'greenhouse', token: 'cerebras' },
  { name: 'Deepgram',           ats_type: 'greenhouse', token: 'deepgram' },
  { name: 'AI21 Labs',          ats_type: 'greenhouse', token: 'ai21labs' },
  { name: 'Aleph Alpha',        ats_type: 'greenhouse', token: 'alephalpha' },
  { name: 'Runway ML',          ats_type: 'greenhouse', token: 'runwayml' },
  { name: 'Midjourney',         ats_type: 'greenhouse', token: 'midjourney' },
  { name: 'Reka AI',            ats_type: 'ashby',      token: 'rekaai' },
  { name: 'Pika',               ats_type: 'ashby',      token: 'pika' },
  { name: 'Cognition',          ats_type: 'ashby',      token: 'cognition-labs' },
  { name: 'Cursor',             ats_type: 'greenhouse', token: 'cursor' },
  { name: 'Poolside',           ats_type: 'ashby',      token: 'poolside' },
  { name: 'Magic.dev',          ats_type: 'ashby',      token: 'magic' },
  { name: 'Codegen',            ats_type: 'ashby',      token: 'codegen' },
  { name: 'Sourcegraph',        ats_type: 'greenhouse', token: 'sourcegraph' },
  { name: 'Codeium',            ats_type: 'greenhouse', token: 'exafunction' },
  { name: 'Tabnine',            ats_type: 'greenhouse', token: 'tabnine' },
  { name: 'Kite',               ats_type: 'greenhouse', token: 'kite-hq' },

  // ─ Developer tools / infra ────────────────────────────────────────────
  { name: 'Pulumi',             ats_type: 'greenhouse', token: 'pulumi' },
  { name: 'Temporal',           ats_type: 'greenhouse', token: 'temporal-technologies' },
  { name: 'Dagger',             ats_type: 'ashby',      token: 'dagger' },
  { name: 'Warp',               ats_type: 'greenhouse', token: 'warp' },
  { name: 'Zed',                ats_type: 'ashby',      token: 'zed' },
  { name: 'Raycast',            ats_type: 'ashby',      token: 'raycast' },
  { name: 'GitButler',          ats_type: 'ashby',      token: 'gitbutler' },
  { name: 'Pieces',             ats_type: 'greenhouse', token: 'pieces-for-developers' },
  { name: 'Swimm',              ats_type: 'greenhouse', token: 'swimm' },
  { name: 'Nx',                 ats_type: 'lever',      token: 'nrwl' },
  { name: 'Depot',              ats_type: 'ashby',      token: 'depot' },
  { name: 'Earthly',            ats_type: 'lever',      token: 'earthly' },
  { name: 'Tilt',               ats_type: 'lever',      token: 'tilt-dev' },
  { name: 'Skaffold',           ats_type: 'greenhouse', token: 'skaffold' },
  { name: 'Buildkite',          ats_type: 'lever',      token: 'buildkite' },
  { name: 'Semaphore',          ats_type: 'lever',      token: 'semaphoreci' },
  { name: 'CircleCI',           ats_type: 'greenhouse', token: 'circleci' },  // re-verify
  { name: 'GitHub',             ats_type: 'greenhouse', token: 'github' },
  { name: 'Vercel',             ats_type: 'ashby',      token: 'vercel' },     // re-verify
  { name: 'Railway',            ats_type: 'ashby',      token: 'railway' },    // re-verify
  { name: 'Render',             ats_type: 'greenhouse', token: 'render' },     // re-verify
  { name: 'Fly.io',             ats_type: 'ashby',      token: 'flyio' },      // re-verify
  { name: 'Supabase',           ats_type: 'ashby',      token: 'supabase' },   // re-verify
  { name: 'Neon',               ats_type: 'ashby',      token: 'neondatabase' }, // re-verify
  { name: 'Turso',              ats_type: 'ashby',      token: 'turso' },      // re-verify
  { name: 'Xata',               ats_type: 'lever',      token: 'xataio' },
  { name: 'Convex',             ats_type: 'ashby',      token: 'convex-dev' },
  { name: 'Upstash',            ats_type: 'lever',      token: 'upstash' },
  { name: 'Momento',            ats_type: 'lever',      token: 'momentohq' },
  { name: 'Nango',              ats_type: 'ashby',      token: 'nango' },
  { name: 'Stainless',          ats_type: 'ashby',      token: 'stainlessapi' },
  { name: 'Speakeasy',          ats_type: 'ashby',      token: 'speakeasyapi' },
  { name: 'Fern',               ats_type: 'ashby',      token: 'fern' },
  { name: 'Zuplo',              ats_type: 'ashby',      token: 'zuplo' },

  // ─ Observability / monitoring ─────────────────────────────────────────
  { name: 'Honeycomb',          ats_type: 'lever',      token: 'honeycombio' },
  { name: 'Axiom',              ats_type: 'ashby',      token: 'axiom' },
  { name: 'Betterstack',        ats_type: 'lever',      token: 'betterstack' },
  { name: 'Signoz',             ats_type: 'ashby',      token: 'signoz' },
  { name: 'Highlight.io',       ats_type: 'lever',      token: 'highlight' },
  { name: 'Treblle',            ats_type: 'ashby',      token: 'treblle' },
  { name: 'Checkly',            ats_type: 'lever',      token: 'checkly' },
  { name: 'Cronitor',           ats_type: 'lever',      token: 'cronitor' },
  { name: 'Opsgenie',           ats_type: 'greenhouse', token: 'atlassian' },  // same as Atlassian

  // ─ Data / Analytics ───────────────────────────────────────────────────
  { name: 'Dagster',            ats_type: 'greenhouse', token: 'dagster-labs' },
  { name: 'Prefect',            ats_type: 'greenhouse', token: 'prefect' },
  { name: 'Astronomer',         ats_type: 'greenhouse', token: 'astronomer' },
  { name: 'Monte Carlo',        ats_type: 'greenhouse', token: 'montecarlodata' },
  { name: 'Datafold',           ats_type: 'lever',      token: 'datafold' },
  { name: 'Atlan',              ats_type: 'greenhouse', token: 'atlan' },
  { name: 'Lightdash',          ats_type: 'ashby',      token: 'lightdash' },
  { name: 'Evidence',           ats_type: 'ashby',      token: 'evidence-dev' },
  { name: 'Cube',               ats_type: 'greenhouse', token: 'cube-dev' },
  { name: 'ClickHouse',         ats_type: 'greenhouse', token: 'clickhouse' },
  { name: 'Materialize',        ats_type: 'greenhouse', token: 'materialize' },
  { name: 'Redpanda',           ats_type: 'greenhouse', token: 'redpanda-data' },
  { name: 'WarpStream',         ats_type: 'ashby',      token: 'warpstream' },
  { name: 'Imply',              ats_type: 'greenhouse', token: 'imply' },
  { name: 'Firebolt',           ats_type: 'greenhouse', token: 'firebolt' },
  { name: 'Motherduck',         ats_type: 'ashby',      token: 'motherduck' },
  { name: 'RisingWave',         ats_type: 'greenhouse', token: 'risingwave' },
  { name: 'TimescaleDB',        ats_type: 'greenhouse', token: 'timescale' },
  { name: 'QuestDB',            ats_type: 'greenhouse', token: 'questdb' },

  // ─ Security ───────────────────────────────────────────────────────────
  { name: 'Wiz',                ats_type: 'greenhouse', token: 'wiz-inc' },
  { name: 'Snyk',               ats_type: 'greenhouse', token: 'snyk' },
  { name: 'Semgrep',            ats_type: 'greenhouse', token: 'semgrep' },
  { name: 'Socket Security',    ats_type: 'ashby',      token: 'socket' },
  { name: 'Orca Security',      ats_type: 'greenhouse', token: 'orca-security' },
  { name: 'Lacework',           ats_type: 'greenhouse', token: 'lacework' },
  { name: 'Sysdig',             ats_type: 'greenhouse', token: 'sysdig' },
  { name: 'Cyberark',           ats_type: 'greenhouse', token: 'cyberark' },
  { name: 'GitGuardian',        ats_type: 'greenhouse', token: 'gitguardian' },
  { name: 'Trufflesecurity',    ats_type: 'greenhouse', token: 'trufflehog' },
  { name: 'Doppler',            ats_type: 'ashby',      token: 'doppler' },    // re-verify
  { name: 'Infisical',          ats_type: 'ashby',      token: 'infisical' },

  // ─ EU / EMEA remote-first ─────────────────────────────────────────────
  { name: 'Miro',               ats_type: 'greenhouse', token: 'mirocom', country: 'NL' }, // re-verify
  { name: 'Trade Republic',     ats_type: 'greenhouse', token: 'traderepublic', country: 'DE' },
  { name: 'Taxfix',             ats_type: 'greenhouse', token: 'taxfix', country: 'DE' },
  { name: 'Personio',           ats_type: 'greenhouse', token: 'personio', country: 'DE' },  // re-verify
  { name: 'Pitch',              ats_type: 'lever',      token: 'pitch', country: 'DE' },   // re-verify
  { name: 'Phoebe',             ats_type: 'ashby',      token: 'phoebe' },
  { name: 'Memo',               ats_type: 'ashby',      token: 'memo' },
  { name: 'Remote',             ats_type: 'greenhouse', token: 'remote', country: 'IE' },  // re-verify
  { name: 'Oyster',             ats_type: 'greenhouse', token: 'oyster', country: 'IE' },  // re-verify
  { name: 'Multiplier',         ats_type: 'greenhouse', token: 'multiplier' },              // re-verify
  { name: 'Deel',               ats_type: 'greenhouse', token: 'deel' },                    // re-verify
  { name: 'Omnipresent',        ats_type: 'greenhouse', token: 'omnipresent' },
  { name: 'Papaya Global',      ats_type: 'greenhouse', token: 'papayaglobal' },
  { name: 'Atlas',              ats_type: 'greenhouse', token: 'atlas' },
  { name: 'Velocity',           ats_type: 'ashby',      token: 'velocityglobal' },
  { name: 'Hivebrite',          ats_type: 'greenhouse', token: 'hivebrite', country: 'FR' },
  { name: 'Qonto',              ats_type: 'lever',      token: 'qonto', country: 'FR' },
  { name: 'Swan',               ats_type: 'lever',      token: 'swan', country: 'FR' },
  { name: 'Pennylane',          ats_type: 'lever',      token: 'pennylane', country: 'FR' },
  { name: 'PayFit',             ats_type: 'lever',      token: 'payfit', country: 'FR' },
  { name: 'Spendesk',           ats_type: 'lever',      token: 'spendesk', country: 'FR' },
  { name: 'Luko',               ats_type: 'lever',      token: 'luko', country: 'FR' },
  { name: 'Cozero',             ats_type: 'lever',      token: 'cozero', country: 'DE' },
  { name: 'Gorillas',           ats_type: 'greenhouse', token: 'gorillas', country: 'DE' },
  { name: 'Wayve',              ats_type: 'greenhouse', token: 'wayve', country: 'GB' },
  { name: 'Phoebe',             ats_type: 'lever',      token: 'phoebe' },
  { name: 'Stonly',             ats_type: 'lever',      token: 'stonly' },
  { name: 'Scoro',              ats_type: 'lever',      token: 'scoro', country: 'EE' },
  { name: 'Pipedrive',          ats_type: 'greenhouse', token: 'pipedrive', country: 'EE' },
  { name: 'TransferGo',         ats_type: 'greenhouse', token: 'transfergo', country: 'LT' },
  { name: 'Nord Security',      ats_type: 'greenhouse', token: 'nordsecurity', country: 'LT' },
  { name: 'Surfshark',          ats_type: 'greenhouse', token: 'surfshark', country: 'LT' },
  { name: 'Vinted',             ats_type: 'greenhouse', token: 'vinted', country: 'LT' },
  { name: 'Hostinger',          ats_type: 'greenhouse', token: 'hostinger', country: 'LT' },
  { name: 'Paysera',            ats_type: 'greenhouse', token: 'paysera', country: 'LT' },
  { name: 'Bolt',               ats_type: 'greenhouse', token: 'bolt', country: 'EE' },
  { name: 'Wise',               ats_type: 'greenhouse', token: 'wise', country: 'GB' },       // re-verify
  { name: 'Monzo',              ats_type: 'greenhouse', token: 'monzo', country: 'GB' },      // re-verify
  { name: 'Starling Bank',      ats_type: 'greenhouse', token: 'starlingbank', country: 'GB' }, // re-verify
  { name: 'Revolut',            ats_type: 'greenhouse', token: 'revolut', country: 'GB' },    // re-verify
  { name: 'Checkout.com',       ats_type: 'greenhouse', token: 'checkout', country: 'GB' },
  { name: 'SumUp',              ats_type: 'greenhouse', token: 'sumup', country: 'DE' },
  { name: 'Klarna',             ats_type: 'greenhouse', token: 'klarna', country: 'SE' },     // re-verify
  { name: 'Zettle',             ats_type: 'greenhouse', token: 'zettle', country: 'SE' },
  { name: 'Tink',               ats_type: 'greenhouse', token: 'tink', country: 'SE' },
  { name: 'Trustly',            ats_type: 'greenhouse', token: 'trustly', country: 'SE' },
  { name: 'iZettle',            ats_type: 'lever',      token: 'izettle', country: 'SE' },
  { name: 'Kahoot',             ats_type: 'greenhouse', token: 'kahoot', country: 'NO' },
  { name: 'Whereby',            ats_type: 'lever',      token: 'whereby', country: 'NO' },
  { name: 'Superside',          ats_type: 'greenhouse', token: 'superside', country: 'NO' },
  { name: 'Proxify',            ats_type: 'greenhouse', token: 'proxify', country: 'SE' },
  { name: 'Remote-first Capital', ats_type: 'lever',   token: 'remotefirstcapital' },        // re-verify

  // ─ Education / learning ───────────────────────────────────────────────
  { name: 'Brilliant',          ats_type: 'greenhouse', token: 'brilliant' },
  { name: 'Mimo',               ats_type: 'greenhouse', token: 'mimo' },
  { name: 'Scrimba',            ats_type: 'lever',      token: 'scrimba' },
  { name: 'Educative',          ats_type: 'lever',      token: 'educativeinc' },
  { name: 'Codecademy',         ats_type: 'greenhouse', token: 'codecademy' },
  { name: 'Codementor',         ats_type: 'greenhouse', token: 'codementor' },
  { name: 'Pluralsight',        ats_type: 'greenhouse', token: 'pluralsight' },
  { name: 'O\'Reilly Media',    ats_type: 'greenhouse', token: 'oreillymedia' },
  { name: 'Egghead',            ats_type: 'lever',      token: 'egghead' },

  // ─ Product / No-code / CMS ─────────────────────────────────────────────
  { name: 'Framer',             ats_type: 'ashby',      token: 'framer' },
  { name: 'Webflow',            ats_type: 'greenhouse', token: 'webflow' },     // re-verify
  { name: 'Ghost',              ats_type: 'ashby',      token: 'ghost-foundation' },
  { name: 'Sanity',             ats_type: 'ashby',      token: 'sanity' },      // re-verify
  { name: 'Prismic',            ats_type: 'greenhouse', token: 'prismic' },
  { name: 'Hygraph',            ats_type: 'greenhouse', token: 'hygraph' },
  { name: 'Contentful',         ats_type: 'greenhouse', token: 'contentful' },  // re-verify
  { name: 'Storyblok',          ats_type: 'greenhouse', token: 'storyblok' },   // re-verify (but UK jobs only)
  { name: 'Directus',           ats_type: 'lever',      token: 'directus' },
  { name: 'Strapi',             ats_type: 'greenhouse', token: 'strapi', country: 'FR' },
  { name: 'Payload CMS',        ats_type: 'ashby',      token: 'payloadcms' },

  // ─ HR / Remote work infra ─────────────────────────────────────────────
  { name: 'Rippling',           ats_type: 'greenhouse', token: 'rippling' },    // re-verify
  { name: 'Hibob',              ats_type: 'greenhouse', token: 'hibob', country: 'IL' },
  { name: 'Leapsome',           ats_type: 'greenhouse', token: 'leapsome', country: 'DE' },
  { name: 'Lattice',            ats_type: 'greenhouse', token: 'lattice' },     // re-verify
  { name: 'Workable',           ats_type: 'greenhouse', token: 'workable', country: 'GR' }, // re-verify
  { name: 'Recruitee',          ats_type: 'greenhouse', token: 'recruitee', country: 'NL' },

  // ─ Marketing / Growth ─────────────────────────────────────────────────
  { name: 'Mailchimp',          ats_type: 'greenhouse', token: 'mailchimp' },
  { name: 'Klaviyo',            ats_type: 'greenhouse', token: 'klaviyo' },
  { name: 'Customer.io',        ats_type: 'lever',      token: 'customerio' },
  { name: 'Segment',            ats_type: 'greenhouse', token: 'segment' },
  { name: 'mParticle',          ats_type: 'greenhouse', token: 'mparticle' },
  { name: 'Iterable',           ats_type: 'greenhouse', token: 'iterable' },
  { name: 'Braze',              ats_type: 'greenhouse', token: 'braze' },
  { name: 'Lob',                ats_type: 'lever',      token: 'lob' },
  { name: 'Twilio',             ats_type: 'greenhouse', token: 'twilio' },      // re-verify
  { name: 'Vonage',             ats_type: 'greenhouse', token: 'vonage' },      // re-verify
  { name: 'MessageBird',        ats_type: 'greenhouse', token: 'bird' },        // re-verify (Bird)
  { name: 'Sinch',              ats_type: 'greenhouse', token: 'sinch', country: 'SE' },
  { name: 'Bandwidth',          ats_type: 'greenhouse', token: 'bandwidth' },
  { name: 'Telnyx',             ats_type: 'greenhouse', token: 'telnyx' },
  { name: 'Vapi',               ats_type: 'ashby',      token: 'vapi' },

  // ─ E-commerce / payments ──────────────────────────────────────────────
  { name: 'Gorgias',            ats_type: 'greenhouse', token: 'gorgias', country: 'FR' },
  { name: 'Recharge',           ats_type: 'greenhouse', token: 'recharge' },
  { name: 'Nacelle',            ats_type: 'greenhouse', token: 'nacelle' },
  { name: 'Algolia',            ats_type: 'greenhouse', token: 'algolia' },     // re-verify
  { name: 'Elasticsearch',      ats_type: 'greenhouse', token: 'elastic' },     // same as Elastic re-verify
  { name: 'Adyen',              ats_type: 'greenhouse', token: 'adyen', country: 'NL' },
  { name: 'Airwallex',          ats_type: 'greenhouse', token: 'airwallex', country: 'AU' },
  { name: 'Tabby',              ats_type: 'greenhouse', token: 'tabby' },
  { name: 'Paidy',              ats_type: 'greenhouse', token: 'paidy' },

  // ─ Open-source / infra ────────────────────────────────────────────────
  { name: 'HashiCorp',          ats_type: 'greenhouse', token: 'hashicorp' },   // re-verify
  { name: 'Grafana Labs',       ats_type: 'greenhouse', token: 'grafanalabs' }, // re-verify
  { name: 'Elastic',            ats_type: 'greenhouse', token: 'elastic' },     // re-verify
  { name: 'Cerbos',             ats_type: 'ashby',      token: 'cerbos' },
  { name: 'Ory',                ats_type: 'greenhouse', token: 'ory' },
  { name: 'Permit.io',          ats_type: 'ashby',      token: 'permitio' },
  { name: 'Clerk',              ats_type: 'ashby',      token: 'clerk' },       // re-verify
  { name: 'Stytch',             ats_type: 'greenhouse', token: 'stytch' },      // re-verify
  { name: 'WorkOS',             ats_type: 'ashby',      token: 'workos' },      // re-verify
  { name: 'Oso',                ats_type: 'greenhouse', token: 'osohq' },
  { name: 'Cerbos',             ats_type: 'lever',      token: 'cerbos' },

  // ─ B2B SaaS (various) ─────────────────────────────────────────────────
  { name: 'Loom',               ats_type: 'ashby',      token: 'loom' },        // re-verify
  { name: 'Descript',           ats_type: 'greenhouse', token: 'descript' },    // re-verify
  { name: 'Notion',             ats_type: 'greenhouse', token: 'notion' },      // re-verify
  { name: 'Linear',             ats_type: 'ashby',      token: 'linear' },      // re-verify
  { name: 'Height',             ats_type: 'ashby',      token: 'height' },
  { name: 'Plane',              ats_type: 'ashby',      token: 'plane' },
  { name: 'Aha!',               ats_type: 'greenhouse', token: 'aha' },
  { name: 'Productboard',       ats_type: 'greenhouse', token: 'productboard', country: 'CZ' },
  { name: 'Fibery',             ats_type: 'lever',      token: 'fibery' },
  { name: 'Canny',              ats_type: 'lever',      token: 'canny' },
  { name: 'Liveblocks',         ats_type: 'ashby',      token: 'liveblocks' },  // re-verify
  { name: 'Tldraw',             ats_type: 'ashby',      token: 'tldraw' },
  { name: 'Mural',              ats_type: 'greenhouse', token: 'mural' },
  { name: 'Lucidspark',         ats_type: 'greenhouse', token: 'lucidchart' },
  { name: 'Crisp',              ats_type: 'lever',      token: 'crisp', country: 'FR' },
  { name: 'Intercom',           ats_type: 'greenhouse', token: 'intercom' },    // re-verify
  { name: 'Tidio',              ats_type: 'greenhouse', token: 'tidio', country: 'PL' },
  { name: 'LiveChat',           ats_type: 'greenhouse', token: 'livechat', country: 'PL' },
  { name: 'Chatbase',           ats_type: 'ashby',      token: 'chatbase' },
  { name: 'Chatwoot',           ats_type: 'greenhouse', token: 'chatwoot' },
  { name: 'Cal.com',            ats_type: 'ashby',      token: 'calcom' },
  { name: 'Typeform',           ats_type: 'greenhouse', token: 'typeform', country: 'ES' }, // re-verify
  { name: 'Paperform',          ats_type: 'lever',      token: 'paperform' },
  { name: 'Fillout',            ats_type: 'ashby',      token: 'fillout' },
  { name: 'Tally',              ats_type: 'ashby',      token: 'tally' },
  { name: 'Documenso',          ats_type: 'ashby',      token: 'documenso' },
  { name: 'PandaDoc',           ats_type: 'greenhouse', token: 'pandadoc' },
  { name: 'Plumsail',           ats_type: 'lever',      token: 'plumsail' },
  { name: 'Scribe',             ats_type: 'greenhouse', token: 'scribehow' },
  { name: 'Archbee',            ats_type: 'lever',      token: 'archbee' },

  // ─ Infrastructure / network ───────────────────────────────────────────
  { name: 'Cloudflare',         ats_type: 'greenhouse', token: 'cloudflare' },  // re-verify
  { name: 'Fastly',             ats_type: 'greenhouse', token: 'fastly' },      // re-verify
  { name: 'Cloudinary',         ats_type: 'lever',      token: 'cloudinary' },  // re-verify
  { name: 'Imgix',              ats_type: 'lever',      token: 'imgix' },
  { name: 'Bunny.net',          ats_type: 'greenhouse', token: 'bunnynet' },
  { name: 'Netlify',            ats_type: 'greenhouse', token: 'netlify' },      // re-verify
  { name: 'Deno',               ats_type: 'lever',      token: 'denoland' },
  { name: 'Bun',                ats_type: 'ashby',      token: 'oven' },
  { name: 'Vite',               ats_type: 'ashby',      token: 'vitejs' },
  { name: 'Nx / Nrwl',         ats_type: 'lever',      token: 'nrwl' },
  { name: 'SST',                ats_type: 'ashby',      token: 'sst' },

  // ─ Fully-distributed / remote-first known EMEA employers ─────────────
  { name: 'Automattic',         ats_type: 'greenhouse', token: 'automattic' },
  { name: 'Elastic',            ats_type: 'greenhouse', token: 'elastic' },  // already in DB but verify EMEA
  { name: 'GitLab',             ats_type: 'greenhouse', token: 'gitlab' },
  { name: 'Toptal',             ats_type: 'greenhouse', token: 'toptal' },
  { name: 'Lemon.io',           ats_type: 'lever',      token: 'lemonio' },
  { name: '1Password',          ats_type: 'greenhouse', token: '1password' },
  { name: 'Mozilla',            ats_type: 'greenhouse', token: 'mozilla' },
  { name: 'Wikimedia Foundation', ats_type: 'greenhouse', token: 'wikimedia' },
  { name: 'Netlify',            ats_type: 'lever',      token: 'netlify' },   // lever variant
  { name: 'Basecamp',           ats_type: 'greenhouse', token: 'basecamp' },  // HEY / Basecamp
  { name: 'Buffer',             ats_type: 'greenhouse', token: 'buffer' },
  { name: 'Doist',              ats_type: 'ashby',      token: 'doist' },     // Todoist / Twist
  { name: 'Remote Technology',  ats_type: 'ashby',      token: 'remotetechnology' },
  { name: 'Hopin',              ats_type: 'lever',      token: 'hopin' },
  { name: 'Whereby',            ats_type: 'greenhouse', token: 'whereby' },
  { name: 'Daily.co',           ats_type: 'greenhouse', token: 'daily' },
  { name: 'Livekit',            ats_type: 'ashby',      token: 'livekit' },
  { name: 'Agora',              ats_type: 'greenhouse', token: 'agora' },

  // ─ Additional EU/EMEA fintechs ────────────────────────────────────────
  { name: 'N26',                ats_type: 'greenhouse', token: 'n26', country: 'DE' },
  { name: 'Bunq',               ats_type: 'greenhouse', token: 'bunq', country: 'NL' },
  { name: 'Paysend',            ats_type: 'greenhouse', token: 'paysend', country: 'GB' },
  { name: 'Currencycloud',      ats_type: 'greenhouse', token: 'currencycloud', country: 'GB' },
  { name: 'Form3',              ats_type: 'greenhouse', token: 'form3', country: 'GB' },
  { name: 'GoCardless',         ats_type: 'greenhouse', token: 'gocardless', country: 'GB' },
  { name: 'Monese',             ats_type: 'lever',      token: 'monese', country: 'GB' },
  { name: 'Soldo',              ats_type: 'greenhouse', token: 'soldo', country: 'GB' },
  { name: 'Pleo',               ats_type: 'greenhouse', token: 'pleo', country: 'DK' },
  { name: 'Ageras',             ats_type: 'greenhouse', token: 'ageras', country: 'DK' },
  { name: 'Lunar',              ats_type: 'greenhouse', token: 'lunarway', country: 'DK' },

  // ─ Turkish tech companies ─────────────────────────────────────────────
  { name: 'Trendyol',           ats_type: 'greenhouse', token: 'trendyol', country: 'TR' },
  { name: 'Hepsiburada',        ats_type: 'greenhouse', token: 'hepsiburada', country: 'TR' },
  { name: 'Getir',              ats_type: 'greenhouse', token: 'getir', country: 'TR' },
  { name: 'Insider',            ats_type: 'lever',      token: 'useinsider', country: 'TR' },
  { name: 'Pozitron',           ats_type: 'lever',      token: 'pozitron', country: 'TR' },
  { name: 'Foriba',             ats_type: 'lever',      token: 'foriba', country: 'TR' },
  { name: 'Alotech',            ats_type: 'lever',      token: 'alotech', country: 'TR' },
  { name: 'Logo Software',      ats_type: 'lever',      token: 'logoyazilim', country: 'TR' },
  { name: 'Arcelik',            ats_type: 'greenhouse', token: 'arcelik', country: 'TR' },
  { name: 'Peak',               ats_type: 'greenhouse', token: 'peakgames', country: 'TR' },
  { name: 'Dream Games',        ats_type: 'greenhouse', token: 'dreamgames', country: 'TR' },
  { name: 'Spyke Games',        ats_type: 'lever',      token: 'spykegames', country: 'TR' },
  { name: 'Gram Games',         ats_type: 'lever',      token: 'gramgames', country: 'TR' },
  { name: 'Kolektif House',     ats_type: 'lever',      token: 'kolektifhouse', country: 'TR' },
  { name: 'Macellan',           ats_type: 'lever',      token: 'macellan', country: 'TR' },
  { name: 'Softtech',           ats_type: 'lever',      token: 'softtech', country: 'TR' },
  { name: 'Intertech',          ats_type: 'lever',      token: 'intertech', country: 'TR' },
  { name: 'Mindbridge',         ats_type: 'lever',      token: 'mindbridge', country: 'TR' },
  { name: 'Markamolo',          ats_type: 'lever',      token: 'markamolo', country: 'TR' },
]

// Deduplicate by token
const seen = new Set<string>()
const uniqueCandidates = CANDIDATES.filter(c => {
  const key = `${c.ats_type}:${c.token}`
  if (seen.has(key)) return false
  seen.add(key)
  return true
})

async function main() {
  console.error(`Checking ${uniqueCandidates.length} candidates...`)

  const verified: VerifiedCompany[] = []
  const failed: string[] = []

  const CONCURRENCY = 8
  for (let i = 0; i < uniqueCandidates.length; i += CONCURRENCY) {
    const batch = uniqueCandidates.slice(i, i + CONCURRENCY)
    const results = await Promise.allSettled(batch.map(c => checkCandidate(c)))
    for (let j = 0; j < results.length; j++) {
      const r = results[j]
      const c = batch[j]
      if (r.status === 'fulfilled' && r.value) {
        verified.push(r.value)
        console.error(`✓ ${c.name} (${r.value.verified_job_count} EMEA jobs): ${r.value.sample_job}`)
      } else {
        failed.push(c.name)
        console.error(`✗ ${c.name}`)
      }
    }
  }

  console.error(`\nVerified: ${verified.length} | Failed: ${failed.length}`)

  // Output JSON suitable for /api/internal/bulk-add-companies
  const payload = {
    companies: verified.map(v => ({
      name: v.name,
      ats_type: v.ats_type,
      ats_board_token: v.ats_board_token,
      domain: v.domain,
      country: v.country ?? 'US',
    }))
  }
  console.log(JSON.stringify(payload, null, 2))
}

main().catch(e => { console.error(e); process.exit(1) })
