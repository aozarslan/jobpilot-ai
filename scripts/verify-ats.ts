/**
 * verify-ats.ts
 *
 * 1. Verify all SR-tagged companies with strict check:
 *      totalFound >= 1  AND  SR company name ≈ our company name (normalized)
 *    False positives → back to 'manual'.
 *
 * 2. Re-probe manual companies with strict probes (SR + Workable).
 *    Recruitee: API broken (returns 404, Tellent rebranded) — skip.
 *    Teamtailor: no public no-auth JSON API — skip.
 *
 * 3. Report: real SR companies + job counts per company, remaining manual count,
 *    Turkish-company jobs passing pre-filter.
 *
 * Run: railway run --service web npx tsx scripts/verify-ats.ts
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../lib/db/schema'
import { eq, and, sql } from 'drizzle-orm'
import { passesPreFilter } from '../lib/jobs/classify'

const rawUrl = process.env.DATABASE_URL ?? ''
const publicUrl = rawUrl
  .replace('postgres.railway.internal:5432', 'tokaido.proxy.rlwy.net:34299')
  .replace('@postgres.railway.internal', '@tokaido.proxy.rlwy.net:34299')
const client = postgres(publicUrl, { max: 1, ssl: 'require' })
const db = drizzle(client, { schema })
const { companies, jobs } = schema

// ── Name normalizer ───────────────────────────────────────────────────────────

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function namesMatch(ourName: string, apiName: string): boolean {
  const a = norm(ourName)
  const b = norm(apiName)
  if (!a || !b || a.length < 2 || b.length < 2) return false
  // Exact match
  if (a === b) return true
  // One is prefix/suffix of the other (min 4 chars)
  const minLen = Math.min(a.length, b.length)
  if (minLen >= 4 && (a.startsWith(b.slice(0, minLen)) || b.startsWith(a.slice(0, minLen)))) return true
  // One contains the other
  if (a.length >= 4 && b.includes(a)) return true
  if (b.length >= 4 && a.includes(b)) return true
  return false
}

// ── SmartRecruiters strict probe ──────────────────────────────────────────────

interface SRProbeResult {
  ok: boolean
  srName: string | null
  totalFound: number
}

async function probeSRStrict(token: string): Promise<SRProbeResult> {
  try {
    const r = await fetch(
      `https://api.smartrecruiters.com/v1/companies/${token}/postings?limit=1`,
      { signal: AbortSignal.timeout(10000) }
    )
    if (!r.ok) return { ok: false, srName: null, totalFound: 0 }
    const d = await r.json()
    const totalFound = d.totalFound ?? 0
    const srName: string | null = d.content?.[0]?.company?.name ?? null
    return { ok: totalFound >= 1 && srName !== null, srName, totalFound }
  } catch { return { ok: false, srName: null, totalFound: 0 } }
}

// ── Workable strict probe ─────────────────────────────────────────────────────

interface WorkableProbeResult {
  ok: boolean
  wkName: string | null
  jobCount: number
}

async function probeWorkableStrict(token: string): Promise<WorkableProbeResult> {
  try {
    const r = await fetch(
      `https://apply.workable.com/api/v1/widget/accounts/${token}`,
      { signal: AbortSignal.timeout(10000) }
    )
    if (!r.ok) return { ok: false, wkName: null, jobCount: 0 }
    const d = await r.json()
    const wkName: string | null = d.name ?? null
    const jobCount = Array.isArray(d.jobs) ? d.jobs.length : 0
    // Account exists if we get 200 + a name (even with 0 current jobs)
    return { ok: wkName !== null, wkName, jobCount }
  } catch { return { ok: false, wkName: null, jobCount: 0 } }
}

// ── Token slug generation ─────────────────────────────────────────────────────

function slugsFor(name: string, domain: string | null, careersUrl: string | null): string[] {
  const slugs = new Set<string>()

  // From careers URL
  if (careersUrl) {
    const url = careersUrl.toLowerCase()
    const srM = url.match(/smartrecruiters\.com\/([a-z0-9_-]+)/i)
    if (srM) slugs.add(srM[1])
    const wkM = url.match(/workable\.com\/([a-z0-9_-]+)/i)
    if (wkM) slugs.add(wkM[1])
  }

  // From domain
  if (domain) slugs.add(domain.split('.')[0].toLowerCase())

  // From name
  const noSpaces = name.toLowerCase().replace(/[^a-z0-9]/g, '')
  const hyphenated = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  slugs.add(noSpaces)
  slugs.add(hyphenated)

  return [...slugs].filter(s => s.length >= 2)
}

// ── Main ──────────────────────────────────────────────────────────────────────

const CONCURRENCY = 5

async function main() {
  // ── 1. Verify existing SR companies ──────────────────────────────────────
  const srCompanies = await db.select()
    .from(companies)
    .where(and(eq(companies.ats_type, 'smartrecruiters'), eq(companies.is_active, true)))

  console.log(`\nVerifying ${srCompanies.length} SmartRecruiters companies...`)

  let srReal = 0, srReset = 0
  const srResults: { name: string; token: string; srName: string; totalFound: number }[] = []

  for (let i = 0; i < srCompanies.length; i += CONCURRENCY) {
    const batch = srCompanies.slice(i, i + CONCURRENCY)
    await Promise.allSettled(batch.map(async c => {
      const token = c.ats_board_token!
      const result = await probeSRStrict(token)

      if (result.ok && result.srName && namesMatch(c.name, result.srName)) {
        srReal++
        srResults.push({ name: c.name, token, srName: result.srName, totalFound: result.totalFound })
      } else {
        // False positive — reset to manual, clear token
        await db.update(companies)
          .set({ ats_type: 'manual', ats_board_token: null })
          .where(eq(companies.id, c.id))
        srReset++
        if (result.totalFound > 0) {
          // Has jobs but name mismatch — note it
          console.log(`  ⚠ name mismatch: ${c.name} | SR says "${result.srName}" totalFound=${result.totalFound}`)
        }
      }
    }))
  }

  console.log(`\n  Real SR: ${srReal}  False positives reset: ${srReset}`)
  console.log('\n  Real SR companies:')
  for (const r of srResults.sort((a, b) => b.totalFound - a.totalFound)) {
    console.log(`    ${r.name.padEnd(32)} token=${r.token}  totalFound=${r.totalFound}`)
  }

  // ── 2. Re-probe manual companies with strict rules ────────────────────────
  const manualCompanies = await db.select()
    .from(companies)
    .where(and(eq(companies.ats_type, 'manual'), eq(companies.is_active, true)))

  console.log(`\nRe-probing ${manualCompanies.length} manual companies (SR + Workable)...`)

  let newSR = 0, newWK = 0, stillManual = 0

  for (let i = 0; i < manualCompanies.length; i += CONCURRENCY) {
    const batch = manualCompanies.slice(i, i + CONCURRENCY)
    await Promise.allSettled(batch.map(async c => {
      const slugs = slugsFor(c.name, c.domain, c.careers_url)
      let found = false

      // Try SmartRecruiters first
      for (const slug of slugs) {
        const result = await probeSRStrict(slug)
        if (result.ok && result.srName && namesMatch(c.name, result.srName)) {
          await db.update(companies)
            .set({ ats_type: 'smartrecruiters', ats_board_token: slug })
            .where(eq(companies.id, c.id))
          console.log(`  ✓ SR  ${c.name.padEnd(30)} ${slug} (SR says: "${result.srName}", ${result.totalFound} jobs)`)
          newSR++
          found = true
          break
        }
      }
      if (found) return

      // Try Workable
      for (const slug of slugs) {
        const result = await probeWorkableStrict(slug)
        if (result.ok && result.wkName && namesMatch(c.name, result.wkName)) {
          await db.update(companies)
            .set({ ats_type: 'workable', ats_board_token: slug })
            .where(eq(companies.id, c.id))
          console.log(`  ✓ WK  ${c.name.padEnd(30)} ${slug} (WK says: "${result.wkName}", ${result.jobCount} jobs)`)
          newWK++
          found = true
          break
        }
      }
      if (!found) stillManual++
    }))
  }

  console.log(`\n  New SR: ${newSR}  New Workable: ${newWK}  Still manual: ${stillManual}`)

  // Note on Recruitee and Teamtailor
  console.log('\n  Recruitee: SKIPPED — {slug}.recruitee.com/api/offers/ returns 404 (Tellent rebrand)')
  console.log('  Teamtailor: SKIPPED — no public no-auth JSON API; REST API requires OAuth token')

  // ── 3. Final ATS summary ──────────────────────────────────────────────────
  const atsCounts = await db
    .select({ t: companies.ats_type, n: sql<number>`count(*)::int` })
    .from(companies).where(eq(companies.is_active, true))
    .groupBy(companies.ats_type).orderBy(sql`count(*) desc`)
  console.log('\n══ Final active companies by ATS ══')
  for (const a of atsCounts) console.log(`  ${(a.t ?? 'null').padEnd(20)} ${a.n}`)

  // ── 4. SR jobs by company (in DB) ─────────────────────────────────────────
  const srJobRows = await db
    .select({ co: jobs.company_name, n: sql<number>`count(*)::int` })
    .from(jobs).where(eq(jobs.source, 'smartrecruiters'))
    .groupBy(jobs.company_name).orderBy(sql`count(*) desc`)
  console.log('\n══ SR jobs in DB by company ══')
  for (const r of srJobRows) console.log(`  ${r.co.padEnd(32)} ${r.n}`)

  // ── 5. Turkish-company jobs passing pre-filter ────────────────────────────
  const { inArray } = await import('drizzle-orm')
  const turkCompanies = await db.select({ id: companies.id })
    .from(companies).where(eq(companies.is_turkish, true))
  const turkIds = turkCompanies.map(c => c.id)

  const turkJobs = turkIds.length > 0
    ? await db.select({ title: jobs.title, company_name: jobs.company_name, location: jobs.location, remote_eligible: jobs.remote_eligible, posted_at: jobs.posted_at, source: jobs.source, first_seen_at: jobs.first_seen_at })
        .from(jobs).where(inArray(jobs.company_id, turkIds)).limit(2000)
    : []

  const turkPass = turkJobs.filter(j => passesPreFilter({
    title: j.title, remote_eligible: j.remote_eligible ?? null,
    posted_at: j.posted_at ?? null, source: j.source, first_seen_at: j.first_seen_at ?? null,
  }))

  console.log(`\n══ Turkish-company jobs passing pre-filter ══`)
  console.log(`  Total: ${turkJobs.length}  Passing: ${turkPass.length}`)
  for (const j of turkPass.slice(0, 15)) {
    console.log(`  ${j.company_name.padEnd(22)}  ${j.title.slice(0, 50)}`)
  }

  await client.end()
  process.exit(0)
}

main().catch(e => { console.error(e); process.exit(1) })
