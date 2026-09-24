/**
 * Find published recruiting emails for manual companies.
 *
 * Strict rules:
 * - Only accepts: ik@, insankaynaklari@, kariyer@, hr@, jobs@, careers@, recruitment@, recruiting@
 * - General contact addresses (iletisim@, info@, contact@, hello@ …) are BLOCKED
 * - Never guesses or constructs addresses
 * - Never uses personal/free email providers
 * - Stores email + exact source URL + kvkk flag (true if found on KVKK/privacy page)
 *
 * Run: railway run --service web npx tsx scripts/find-speculative-emails.ts
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../lib/db/schema'
import { eq, isNull } from 'drizzle-orm'
import { validateRecruitingEmail, isKvkkUrl } from '../lib/jobs/recruiting-email'

const rawUrl = process.env.DATABASE_URL ?? ''
const publicUrl = rawUrl
  .replace('postgres.railway.internal:5432', 'tokaido.proxy.rlwy.net:34299')
  .replace('@postgres.railway.internal', '@tokaido.proxy.rlwy.net:34299')
const client = postgres(publicUrl, { max: 1, ssl: 'require' })
const db = drizzle(client, { schema })
const { companies } = schema

/**
 * Extract all email addresses from HTML/text that pass recruiting validation.
 */
function extractRecruitingEmails(html: string, domain: string): string[] {
  const emails = new Set<string>()
  const emailRe = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g
  for (const match of html.matchAll(emailRe)) {
    const email = match[0].toLowerCase()
    // Must share some part of domain root
    const emailDomain = email.split('@')[1]
    const domainRoot = domain.replace(/^www\./, '').split('.')[0]
    if (!emailDomain.startsWith(domainRoot) && !emailDomain.includes(domainRoot)) continue
    if (validateRecruitingEmail(email) === null) {
      emails.add(email)
    }
  }
  return [...emails]
}

/** Pages to try for a company, ordered by likelihood of having a recruiting email. */
function pagesToTry(domain: string, careersUrl: string | null, isTurkish: boolean): string[] {
  const base = `https://${domain}`
  const pages: (string | null)[] = [
    careersUrl,
    `${base}/kariyer`,
    `${base}/careers`,
    `${base}/jobs`,
    isTurkish ? `${base}/kvkk` : null,
    isTurkish ? `${base}/gizlilik` : null,
    isTurkish ? `${base}/kisisel-verilerin-korunmasi` : null,
    `${base}/contact`,
    `${base}/iletisim`,
    `${base}/about`,
    `${base}/hakkimizda`,
    `${base}/privacy`,
    `${base}/en/kariyer`,
    `${base}/en/careers`,
  ]
  return [...new Set(pages.filter(Boolean) as string[])]
}

async function fetchPage(url: string): Promise<string | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 6000)
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; JobPilot/1.0)' },
      redirect: 'follow',
    })
    clearTimeout(timer)
    if (!res.ok) return null
    const ct = res.headers.get('content-type') ?? ''
    if (!ct.includes('text/html') && !ct.includes('text/plain')) return null
    return res.text()
  } catch {
    clearTimeout(timer)
    return null
  }
}

async function findEmailForCompany(
  domain: string,
  careersUrl: string | null,
  isTurkish: boolean
): Promise<{ email: string; sourceUrl: string; kvkk: boolean } | null> {
  const pages = pagesToTry(domain, careersUrl, isTurkish)

  for (const url of pages) {
    const html = await fetchPage(url)
    if (!html) continue
    const found = extractRecruitingEmails(html, domain)
    if (found.length) {
      const kvkk = isKvkkUrl(url)
      return { email: found[0], sourceUrl: url, kvkk }
    }
  }
  return null
}

async function main() {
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
  console.log(`To search (have domain): ${toSearch.length}`)
  console.log(`No domain (skipped): ${rows.filter(r => !r.speculative_email && !r.domain).length}\n`)
  console.log('─'.repeat(90))

  const found: Array<{ name: string; email: string; sourceUrl: string; kvkk: boolean }> = []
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
      const flag = result.kvkk ? ' [KVKK PAGE]' : ''
      console.log(`FOUND: ${result.email} (${result.sourceUrl})${flag}`)
      await db.update(companies)
        .set({
          speculative_email:        result.email,
          speculative_email_source: result.sourceUrl,
          speculative_email_kvkk:   result.kvkk,
        })
        .where(eq(companies.id, company.id))
      found.push({ name: company.name, ...result })
    } else {
      console.log('not found')
    }

    await new Promise(r => setTimeout(r, 250))
  }

  console.log('\n' + '─'.repeat(90))
  console.log(`\nResults: found recruiting email for ${found.length}/${toSearch.length} searched companies`)
  console.log(`(+ ${withEmail.length} already had emails)`)
  console.log(`Total with email: ${found.length + withEmail.length}/${rows.length} manual companies\n`)

  if (found.length) {
    console.log('New finds:')
    console.log('  Company                             Email                           Source URL             KVKK')
    console.log('  ' + '─'.repeat(110))
    for (const f of found) {
      console.log(`  ${f.name.padEnd(35)} ${f.email.padEnd(31)} ${f.sourceUrl.padEnd(40)} ${f.kvkk ? 'yes' : ''}`)
    }
  }

  await client.end()
  process.exit(0)
}

main().catch(e => { console.error(e); process.exit(1) })
