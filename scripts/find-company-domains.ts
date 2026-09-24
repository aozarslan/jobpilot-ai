/**
 * Find and verify official website domains for manual companies that have no domain.
 *
 * Verification rule: the fetched page must clearly mention the company name
 * (or a key identifier from it) in the page title, meta description, or h1.
 *
 * Run: railway run --service web npx tsx scripts/find-company-domains.ts
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../lib/db/schema'
import { eq, isNull } from 'drizzle-orm'

const rawUrl = process.env.DATABASE_URL ?? ''
const publicUrl = rawUrl
  .replace('postgres.railway.internal:5432', 'tokaido.proxy.rlwy.net:34299')
  .replace('@postgres.railway.internal', '@tokaido.proxy.rlwy.net:34299')
const client = postgres(publicUrl, { max: 1, ssl: 'require' })
const db = drizzle(client, { schema })
const { companies } = schema

// ── High-confidence hardcoded candidates (verified by fetch below) ─────────────
const KNOWN: Record<string, string> = {
  'Abnormal':                     'abnormalsecurity.com',
  'AccuLynx':                     'acculynx.com',
  'Airspace Link':                'airspacelink.com',
  'Axle Informatics':             'axleinformatics.com',
  'Benzinga':                     'benzinga.com',
  'Bored Panda':                  'boredpanda.com',
  'Copenhagen Optimization':      'copenhageno.com',
  'DomainTools':                  'domaintools.com',
  'Edfinity':                     'edfinity.com',
  'ExtraHop':                     'extrahop.com',
  'HighLevel':                    'gohighlevel.com',
  'Intetics':                     'intetics.com',
  'Lemon.io':                     'lemon.io',
  'Liberty Mutual Insurance':     'libertymutual.com',
  'Lokman Hekim':                 'lokmanhekim.com.tr',
  'Magic Eden':                   'magiceden.io',
  'Masomo Games':                 'masomogames.com',
  'Mitre Media':                  'mitremedia.com',
  'Notably':                      'notably.ai',
  'OkWhen':                       'okwhen.com',
  'Proxify AB':                   'proxify.io',
  'Reactive Markets':             'reactive.markets',
  'Rol Oyun':                     'roloyn.com',
  'Salesforge':                   'salesforge.ai',
  'Sanctuary Computer Inc':       'sanctuary.computer',
  'Shapr3D':                      'shapr3d.com',
  'SLB':                          'slb.com',
  'Storetasker':                  'storetasker.com',
  'Thatchers Cider':              'thatcherscider.co.uk',
  'Toggl: Senior Full Stack':     'toggl.com',
  'Track it Forward':             'trackitforward.com',
  'Tremendous':                   'tremendous.com',
  'Twikey':                       'twikey.com',
  'Wonderdog':                    'wonderdog.com',
  'Yooli':                        'yooli.com',
  'ZoomInfo Technologies LLC':    'zoominfo.com',
}

// ── Turkish char normalization ─────────────────────────────────────────────────
function normalizeTr(s: string): string {
  return s
    .replace(/[İI]/g, 'i').replace(/[Şş]/g, 's').replace(/[Çç]/g, 'c')
    .replace(/[Ğğ]/g, 'g').replace(/[Üü]/g, 'u').replace(/[Öö]/g, 'o')
    .replace(/ı/g, 'i')
    .toLowerCase()
}

/** Generate candidate domains from a company name */
function candidateDomains(name: string): string[] {
  // Strip colon suffix ("Toggl: Senior Full Stack" → "Toggl")
  const base = name.split(':')[0].trim()
  // Strip legal suffixes
  const stripped = base
    .replace(/\s*(LLC|Inc\.|Inc|AB|GmbH|Ltd\.?|S\.A\.|Corp\.?|NearShore.*|Technologies?|Technology|Insurance)\s*$/i, '')
    .trim()

  const normalized = normalizeTr(stripped)
  const slug    = normalized.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  const compact = normalized.replace(/[^a-z0-9]+/g, '')

  const slugs = [...new Set([slug, compact].filter(Boolean))]
  const tlds   = ['.com', '.io', '.com.tr', '.ai', '.app', '.co', '.net', '.dev']
  const result: string[] = []
  for (const s of slugs) {
    for (const tld of tlds) {
      result.push(`${s}${tld}`)
    }
  }
  return result
}

async function fetchPage(url: string): Promise<{ html: string; finalUrl: string } | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 7000)
  try {
    const res = await fetch(`https://${url}`, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; JobPilot/1.0)' },
      redirect: 'follow',
    })
    clearTimeout(timer)
    if (!res.ok) return null
    const ct = res.headers.get('content-type') ?? ''
    if (!ct.includes('text/html')) return null
    return { html: await res.text(), finalUrl: res.url }
  } catch {
    clearTimeout(timer)
    return null
  }
}

/**
 * Check if the page clearly belongs to the company.
 * Extracts key words from the company name and checks if they appear
 * in the page title, h1, or meta description.
 */
function isRightCompany(html: string, companyName: string): boolean {
  const generic = new Set([
    'tech', 'digital', 'solutions', 'systems', 'studio', 'media', 'group',
    'international', 'global', 'services', 'software', 'games', 'game',
    'analytics', 'data', 'cloud', 'health', 'healthcare', 'labs', 'lab',
    'technologies', 'technology', 'llc', 'inc', 'corp', 'gmbh', 'ltd',
    'consulting', 'ventures', 'innovation', 'innovations', 'insights',
  ])

  // Extract key identifiers from company name
  const baseName = companyName.split(':')[0].trim()
  const words = normalizeTr(baseName)
    .split(/[^a-z0-9]+/)
    .filter(w => w.length >= 4 && !generic.has(w))

  if (!words.length) return false // all generic words — can't verify

  // Extract page text snippets to check
  const titleMatch = html.match(/<title[^>]*>([^<]{2,150})<\/title>/i)
  const h1Match    = html.match(/<h1[^>]*>([^<]{2,150})<\/h1>/i)
  const ogTitle    = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']{2,150})["']/i)
                  ?? html.match(/<meta[^>]+content=["']([^"']{2,150})["'][^>]+property=["']og:title["']/i)
  const metaDesc   = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']{5,300})["']/i)
                  ?? html.match(/<meta[^>]+content=["']([^"']{5,300})["'][^>]+name=["']description["']/i)

  const snippets = [
    titleMatch?.[1], h1Match?.[1], ogTitle?.[1], metaDesc?.[1],
  ].filter(Boolean).map(s => normalizeTr(s!))

  if (!snippets.length) return false

  const combined = snippets.join(' ')
  // All key words must appear (for multi-word names), or at least the first key word for single-word
  if (words.length === 1) return combined.includes(words[0])
  return words.every(w => combined.includes(w)) || combined.includes(words[0])
}

async function findDomain(
  name: string
): Promise<{ domain: string; verified: boolean } | null> {
  // 1. Check hardcoded override first — still verify
  const knownDomain = KNOWN[name]
  if (knownDomain) {
    const page = await fetchPage(knownDomain)
    if (page && isRightCompany(page.html, name)) {
      return { domain: knownDomain, verified: true }
    }
    // Hardcoded domain didn't verify — fall through to heuristic
    console.log(`    (hardcoded ${knownDomain} did not verify, trying heuristic)`)
  }

  // 2. Heuristic search
  const candidates = candidateDomains(name)
  for (const domain of candidates) {
    const page = await fetchPage(domain)
    if (!page) continue
    if (isRightCompany(page.html, name)) {
      // Extract clean domain from final URL
      let finalDomain: string
      try {
        finalDomain = new URL(page.finalUrl).hostname.replace(/^www\./, '')
      } catch {
        finalDomain = domain
      }
      return { domain: finalDomain, verified: true }
    }
  }

  return null
}

async function main() {
  const rows = await db
    .select({ id: companies.id, name: companies.name, is_turkish: companies.is_turkish })
    .from(companies)
    .where(eq(companies.ats_type, 'manual'))

  const noDomain = rows.filter(r => !('domain' in r))
  // Re-fetch with domain field
  const allRows = await db
    .select({ id: companies.id, name: companies.name, domain: companies.domain, is_turkish: companies.is_turkish })
    .from(companies)
    .where(eq(companies.ats_type, 'manual'))

  const toDo = allRows.filter(r => !r.domain)
  console.log(`\nCompanies without domain: ${toDo.length}\n`)
  console.log('─'.repeat(90))

  const saved:   Array<{ name: string; domain: string }> = []
  const missed:  Array<string> = []

  for (const [i, company] of toDo.entries()) {
    process.stdout.write(`[${i + 1}/${toDo.length}] ${company.name}... `)

    const result = await findDomain(company.name)
    if (result) {
      console.log(`FOUND: ${result.domain}`)
      await db.update(companies)
        .set({ domain: result.domain })
        .where(eq(companies.id, company.id))
      saved.push({ name: company.name, domain: result.domain })
    } else {
      console.log('not found')
      missed.push(company.name)
    }

    await new Promise(r => setTimeout(r, 300))
  }

  console.log('\n' + '─'.repeat(90))
  console.log(`\nSaved: ${saved.length}/${toDo.length}`)

  if (saved.length) {
    console.log('\nNew domains:')
    for (const s of saved) console.log(`  ${s.name.padEnd(40)} ${s.domain}`)
  }
  if (missed.length) {
    console.log(`\nNot found (${missed.length}) — add manually if needed:`)
    for (const m of missed) console.log(`  ${m}`)
  }

  await client.end()
  process.exit(0)
}

main().catch(e => { console.error(e); process.exit(1) })
