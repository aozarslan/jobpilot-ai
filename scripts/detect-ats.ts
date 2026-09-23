/**
 * detect-ats.ts — probe manual companies and detect their ATS type/token
 *
 * Strategy: for each manual company with a careers_url or domain, try
 * each ATS API endpoint and update the DB when one responds successfully.
 *
 * Run: railway run --service web npx tsx scripts/detect-ats.ts
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../lib/db/schema'
import { eq, and } from 'drizzle-orm'

const rawUrl = process.env.DATABASE_URL ?? ''
const publicUrl = rawUrl
  .replace('postgres.railway.internal:5432', 'tokaido.proxy.rlwy.net:34299')
  .replace('@postgres.railway.internal', '@tokaido.proxy.rlwy.net:34299')
const client = postgres(publicUrl, { max: 1, ssl: 'require' })
const db = drizzle(client, { schema })
const { companies } = schema

// ── ATS probe helpers ─────────────────────────────────────────────────────────

/** Greenhouse: boards.greenhouse.io/{token} returns JSON with jobs array */
async function probeGreenhouse(token: string): Promise<boolean> {
  try {
    const r = await fetch(`https://boards-api.greenhouse.io/v1/boards/${token}/jobs?content=false`,
      { signal: AbortSignal.timeout(8000) })
    if (!r.ok) return false
    const d = await r.json()
    return Array.isArray(d.jobs)
  } catch { return false }
}

/** Lever: jobs.lever.co/{token} returns JSON array */
async function probeLever(token: string): Promise<boolean> {
  try {
    const r = await fetch(`https://api.lever.co/v0/postings/${token}?mode=json`,
      { signal: AbortSignal.timeout(8000) })
    if (!r.ok) return false
    const d = await r.json()
    return Array.isArray(d)
  } catch { return false }
}

/** Ashby: api.ashbyhq.com/posting-api/job-board/{token} */
async function probeAshby(token: string): Promise<boolean> {
  try {
    const r = await fetch(`https://api.ashbyhq.com/posting-api/job-board/${token}`,
      { signal: AbortSignal.timeout(8000) })
    if (!r.ok) return false
    const d = await r.json()
    return Array.isArray(d.jobPostings)
  } catch { return false }
}

/** SmartRecruiters: api.smartrecruiters.com/v1/companies/{token}/postings */
async function probeSmartRecruiters(token: string): Promise<boolean> {
  try {
    const r = await fetch(`https://api.smartrecruiters.com/v1/companies/${token}/postings?limit=1`,
      { signal: AbortSignal.timeout(8000) })
    return r.ok
  } catch { return false }
}

/** Workable: apply.workable.com/api/v1/widget/accounts/{token} */
async function probeWorkable(token: string): Promise<boolean> {
  try {
    const r = await fetch(`https://apply.workable.com/api/v1/widget/accounts/${token}`,
      { signal: AbortSignal.timeout(8000) })
    if (!r.ok) return false
    const d = await r.json()
    return Array.isArray(d.jobs)
  } catch { return false }
}

/** Recruitee: {token}.recruitee.com/api/offers/ */
async function probeRecruitee(token: string): Promise<boolean> {
  try {
    const r = await fetch(`https://${token}.recruitee.com/api/offers/`,
      { signal: AbortSignal.timeout(8000) })
    if (!r.ok) return false
    const d = await r.json()
    return Array.isArray(d.offers)
  } catch { return false }
}

/** Teamtailor: api.teamtailor.com/v1/jobs — requires company slug via subdomain pattern */
async function probeTeamtailor(token: string): Promise<boolean> {
  // Teamtailor public API: {slug}.teamtailor.com/jobs.json
  try {
    const r = await fetch(`https://${token}.teamtailor.com/jobs.json`,
      { signal: AbortSignal.timeout(8000) })
    return r.ok
  } catch { return false }
}

// ── Token extraction from careers URL ────────────────────────────────────────

function extractTokens(careersUrl: string | null, domain: string | null, name: string): string[] {
  const candidates: string[] = []

  if (careersUrl) {
    const url = careersUrl.toLowerCase()
    // Greenhouse patterns
    const ghM = url.match(/greenhouse\.io\/([a-z0-9_-]+)/i)
    if (ghM) candidates.push(ghM[1])
    // Lever
    const lvM = url.match(/lever\.co\/([a-z0-9_-]+)/i)
    if (lvM) candidates.push(lvM[1])
    // Ashby
    const asM = url.match(/ashbyhq\.com\/([a-z0-9_-]+)/i)
    if (asM) candidates.push(asM[1])
    // SmartRecruiters
    const srM = url.match(/smartrecruiters\.com\/([a-z0-9_-]+)/i)
    if (srM) candidates.push(srM[1])
    const srM2 = url.match(/jobs\.smartrecruiters\.com\/([a-z0-9_-]+)/i)
    if (srM2) candidates.push(srM2[1])
    // Workable
    const wkM = url.match(/workable\.com\/([a-z0-9_-]+)/i)
    if (wkM) candidates.push(wkM[1])
    // Recruitee
    const rcM = url.match(/([a-z0-9_-]+)\.recruitee\.com/i)
    if (rcM) candidates.push(rcM[1])
    // Teamtailor
    const ttM = url.match(/([a-z0-9_-]+)\.teamtailor\.com/i)
    if (ttM) candidates.push(ttM[1])
  }

  // Fallback: derive slug from company name
  const slug = name.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 40)
  const slug2 = name.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 40)
  if (domain) {
    const domSlug = domain.split('.')[0]
    candidates.push(domSlug)
  }
  candidates.push(slug, slug2)

  // Deduplicate
  return [...new Set(candidates)].filter(Boolean)
}

interface AtsProbe {
  type: string
  probe: (token: string) => Promise<boolean>
  urlHint?: (url: string) => boolean
}

const ATS_PROBES: AtsProbe[] = [
  { type: 'greenhouse', probe: probeGreenhouse, urlHint: u => u.includes('greenhouse') },
  { type: 'lever', probe: probeLever, urlHint: u => u.includes('lever') },
  { type: 'ashby', probe: probeAshby, urlHint: u => u.includes('ashby') },
  { type: 'smartrecruiters', probe: probeSmartRecruiters, urlHint: u => u.includes('smartrecruiters') },
  { type: 'workable', probe: probeWorkable, urlHint: u => u.includes('workable') },
  { type: 'recruitee', probe: probeRecruitee, urlHint: u => u.includes('recruitee') },
  { type: 'teamtailor', probe: probeTeamtailor, urlHint: u => u.includes('teamtailor') },
]

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  const manualCompanies = await db.select()
    .from(companies)
    .where(and(eq(companies.ats_type, 'manual'), eq(companies.is_active, true)))

  console.log(`\nProbing ${manualCompanies.length} manual companies...\n`)

  const summary: Record<string, number> = {}
  let detected = 0
  let failed = 0

  const CONCURRENCY = 5
  for (let i = 0; i < manualCompanies.length; i += CONCURRENCY) {
    const batch = manualCompanies.slice(i, i + CONCURRENCY)
    await Promise.allSettled(batch.map(async company => {
      const tokens = extractTokens(company.careers_url, company.domain, company.name)
      const url = (company.careers_url ?? '').toLowerCase()

      // Sort probes: if URL hints at a specific ATS, try that first
      const sorted = [...ATS_PROBES].sort((a, b) => {
        const aHint = a.urlHint?.(url) ? -1 : 0
        const bHint = b.urlHint?.(url) ? -1 : 0
        return aHint - bHint
      })

      let found = false
      for (const ats of sorted) {
        for (const token of tokens) {
          if (!token || token.length < 2) continue
          const ok = await ats.probe(token)
          if (ok) {
            await db.update(companies)
              .set({ ats_type: ats.type, ats_board_token: token })
              .where(eq(companies.id, company.id))
            console.log(`  ✓ ${company.name.padEnd(32)} ${ats.type}/${token}`)
            summary[ats.type] = (summary[ats.type] ?? 0) + 1
            detected++
            found = true
            break
          }
        }
        if (found) break
      }

      if (!found) {
        console.log(`  ✗ ${company.name}`)
        failed++
      }
    }))
  }

  console.log('\n══ Detection summary ══')
  for (const [type, count] of Object.entries(summary)) {
    console.log(`  ${type.padEnd(20)} ${count}`)
  }
  console.log(`  ${'still manual'.padEnd(20)} ${failed}`)
  console.log(`  ${'detected'.padEnd(20)} ${detected}`)

  await client.end()
  process.exit(0)
}

main().catch(e => { console.error(e); process.exit(1) })
