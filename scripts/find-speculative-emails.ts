/**
 * Find published recruiting emails for manual companies.
 *
 * For each company without a speculative_email, fetches their careers/contact/KVKK
 * pages and looks for explicitly published recruiting email addresses.
 *
 * Rules:
 * - Only accepts: kariyer@, ik@, hr@, jobs@, careers@, insankaynaklari@,
 *   is@, isveren@, recruiting@, talent@, hiring@, apply@, iletisim@
 * - Never guesses or constructs addresses
 * - Never uses personal email addresses
 * - Stores email + exact source URL
 *
 * Run: railway run --service web npx tsx scripts/find-speculative-emails.ts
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

// Accepted recruiting email username patterns (case-insensitive)
const RECRUITING_PREFIXES = [
  'kariyer', 'ik', 'insankaynaklari', 'is', 'isveren',  // Turkish
  'hr', 'jobs', 'careers', 'recruiting', 'recruitment',
  'talent', 'hiring', 'apply', 'iletisim',
]

const RECRUITING_PREFIX_RE = new RegExp(
  `^(${RECRUITING_PREFIXES.join('|')})@`,
  'i'
)

// Patterns that suggest a personal address (to exclude)
const PERSONAL_EXCLUSION_RE = /\b(gmail|yahoo|hotmail|outlook|icloud)\b/i

/**
 * Extract all email addresses from HTML that match recruiting patterns.
 * Returns array of { email, context }.
 */
function extractRecruitingEmails(html: string, domain: string): Array<{ email: string }> {
  const emails = new Set<string>()

  // Match email patterns in text / mailto: / data-email attributes
  const emailRe = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g
  for (const match of html.matchAll(emailRe)) {
    const email = match[0].toLowerCase()
    if (PERSONAL_EXCLUSION_RE.test(email)) continue
    if (!RECRUITING_PREFIX_RE.test(email)) continue
    // Must share domain root (e.g. ik@company.com for company.com)
    const emailDomain = email.split('@')[1]
    const domainRoot = domain.replace(/^www\./, '').split('.').slice(-2).join('.')
    if (!emailDomain.includes(domainRoot.split('.')[0])) continue
    emails.add(email)
  }

  return [...emails].map(email => ({ email }))
}

/** Pages to try for a company. */
function pagesToTry(domain: string, careersUrl: string | null, isTurkish: boolean): string[] {
  const base = `https://${domain}`
  const pages = [
    careersUrl,
    `${base}/kariyer`,
    `${base}/careers`,
    `${base}/jobs`,
    `${base}/contact`,
    `${base}/iletisim`,
    isTurkish ? `${base}/kvkk` : null,
    isTurkish ? `${base}/gizlilik` : null,
    `${base}/about`,
    `${base}/hakkimizda`,
  ].filter(Boolean) as string[]

  return [...new Set(pages)]
}

async function fetchPage(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(6000),
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; JobPilot/1.0)' },
      redirect: 'follow',
    })
    if (!res.ok) return null
    const ct = res.headers.get('content-type') ?? ''
    if (!ct.includes('text/html') && !ct.includes('text/plain')) return null
    return res.text()
  } catch {
    return null
  }
}

async function findEmailForCompany(
  domain: string,
  careersUrl: string | null,
  isTurkish: boolean
): Promise<{ email: string; sourceUrl: string } | null> {
  const pages = pagesToTry(domain, careersUrl, isTurkish)

  for (const url of pages) {
    const html = await fetchPage(url)
    if (!html) continue
    const found = extractRecruitingEmails(html, domain)
    if (found.length) {
      return { email: found[0].email, sourceUrl: url }
    }
  }
  return null
}

async function main() {
  // Load all manual companies without a speculative_email
  const rows = await db
    .select({
      id:          companies.id,
      name:        companies.name,
      domain:      companies.domain,
      careers_url: companies.careers_url,
      is_turkish:  companies.is_turkish,
      speculative_email: companies.speculative_email,
    })
    .from(companies)
    .where(eq(companies.ats_type, 'manual'))

  const withEmail = rows.filter(r => r.speculative_email)
  const toSearch  = rows.filter(r => !r.speculative_email && r.domain)

  console.log(`\nManual companies: ${rows.length} total`)
  console.log(`Already have email: ${withEmail.length}`)
  console.log(`To search: ${toSearch.length} (have domain)`)
  console.log(`No domain, skipping: ${rows.filter(r => !r.speculative_email && !r.domain).length}\n`)
  console.log('─'.repeat(80))

  const found: Array<{ name: string; email: string; sourceUrl: string }> = []
  let checked = 0

  for (const company of toSearch) {
    checked++
    process.stdout.write(`[${checked}/${toSearch.length}] ${company.name}... `)

    const result = await findEmailForCompany(
      company.domain!,
      company.careers_url,
      company.is_turkish ?? false
    )

    if (result) {
      console.log(`FOUND: ${result.email} (${result.sourceUrl})`)
      await db.update(companies)
        .set({
          speculative_email:        result.email,
          speculative_email_source: result.sourceUrl,
        })
        .where(eq(companies.id, company.id))
      found.push({ name: company.name, email: result.email, sourceUrl: result.sourceUrl })
    } else {
      console.log('not found')
    }

    // Small delay to be polite
    await new Promise(r => setTimeout(r, 300))
  }

  console.log('\n─'.repeat(80))
  console.log(`\nResults: found recruiting email for ${found.length}/${toSearch.length} searched companies`)
  console.log(`(+ ${withEmail.length} already had emails)`)
  console.log(`Total with email: ${found.length + withEmail.length}/${rows.length} manual companies\n`)

  if (found.length) {
    console.log('New finds:')
    for (const f of found) {
      console.log(`  ${f.name.padEnd(35)} ${f.email.padEnd(35)} ${f.sourceUrl}`)
    }
  }

  // Print 5 examples (mix of new + existing)
  const allWithEmail = [
    ...found.map(f => ({ name: f.name, email: f.email, sourceUrl: f.sourceUrl })),
    ...withEmail
      .filter(r => r.speculative_email)
      .map(r => ({ name: r.name, email: r.speculative_email!, sourceUrl: '(pre-existing)' })),
  ].slice(0, 5)

  if (allWithEmail.length) {
    console.log('\n5 examples:')
    console.log('  Company                             Email                           Source URL')
    console.log('  ' + '─'.repeat(110))
    for (const e of allWithEmail) {
      console.log(`  ${e.name.padEnd(35)} ${e.email.padEnd(31)} ${e.sourceUrl}`)
    }
  }

  await client.end()
  process.exit(0)
}

main().catch(e => { console.error(e); process.exit(1) })
