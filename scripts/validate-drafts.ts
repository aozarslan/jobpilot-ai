/**
 * validate-drafts.ts — run validateDraftFacts on specified draft IDs
 * Run: railway run --service web npx tsx scripts/validate-drafts.ts
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../lib/db/schema'
import { eq } from 'drizzle-orm'
import { buildProfileText } from '../lib/claude/profile'

const rawUrl = process.env.DATABASE_URL ?? ''
const publicUrl = rawUrl
  .replace('postgres.railway.internal:5432', 'tokaido.proxy.rlwy.net:34299')
  .replace('@postgres.railway.internal', '@tokaido.proxy.rlwy.net:34299')
const client = postgres(publicUrl, { max: 1, ssl: 'require' })
const db = drizzle(client, { schema })
const { applications, profile } = schema

const DRAFT_IDS = [
  '9d1ec7df-2ec2-4a8e-822f-24b7668b4057',  // Sticker Mule canary
  'cb14bab3-916b-4a6c-97ae-51bd926cd386',  // Wonderdog
]

function validateDraftFacts(draftFull: string, profileText: string): string | null {
  const ratingRe = /\b\d+\.?\d*\s*\/\s*5\b|\b\d+\.?\d*\s*stars?\b/gi
  for (const m of draftFull.matchAll(ratingRe)) {
    if (!profileText.toLowerCase().includes(m[0].toLowerCase())) return `Hallucinated rating: "${m[0]}"`
  }
  const metricRe = /\b(\d[\d,]*)\+?\s*(users?|customers?|sellers?|buyers?|clients?|downloads?|reviews?|ratings?)\b/gi
  for (const m of draftFull.matchAll(metricRe)) {
    const raw = m[0].replace(/,/g, '')
    if (!profileText.replace(/,/g, '').toLowerCase().includes(raw.toLowerCase())) return `Hallucinated metric: "${m[0]}"`
  }
  const pctRe = /\b\d+%\s*(of\s+)?(users?|customers?|revenue|growth|improvement|reduction|increase|decrease)\b/gi
  for (const m of draftFull.matchAll(pctRe)) {
    if (!profileText.toLowerCase().includes(m[0].replace(/\s+/g, ' ').toLowerCase())) return `Hallucinated pct: "${m[0]}"`
  }
  const BANNED: [RegExp, string][] = [
    [/\bowned\s+(it\s+)?end[\s-]to[\s-]end\b/i, '"owned end to end"'],
    [/\blast\s+few\s+years\b/i, '"last few years"'],
    [/\bmeasurable\s+results\b/i, '"measurable results"'],
    [/\bunder\s+real\s+operational\s+pressure\b/i, '"under real operational pressure"'],
    [/\bexactly\s+the\s+kind\s+of\b/i, '"exactly the kind of"'],
    [/\bavailable\s+on\s+request\b/i, '"available on request"'],
    [/^(Hi|Hello|Dear)[^.]{0,20}here[,.]?\s/im, '"[Name] here" opener'],
  ]
  for (const [re, label] of BANNED) { if (re.test(draftFull)) return `Banned phrase: ${label}` }
  const em = (draftFull.match(/—/g) ?? []).length
  if (em > 1) return `Too many em dashes (${em}), max 1`
  return null
}

async function main() {
  const [prof] = await db.select().from(profile).limit(1)
  if (!prof) throw new Error('No profile found')
  const profileText = buildProfileText(prof)

  for (const id of DRAFT_IDS) {
    const [app] = await db
      .select({
        cover_letter: applications.cover_letter,
        email_body:   applications.email_body,
        status:       applications.status,
      })
      .from(applications)
      .where(eq(applications.id, id))

    if (!app) { console.log(`Draft ${id}: NOT FOUND`); continue }

    const full = `${app.cover_letter ?? ''} ${app.email_body ?? ''}`
    const violation = validateDraftFacts(full, profileText)
    const emCount = (full.match(/—/g) ?? []).length
    const hasCVAttached = /cv is attached|özgeçmiş(im)? ek/i.test(full)
    const hasGitHub = full.includes('github.com/')
    const hasLinkedIn = full.includes('linkedin.com/')

    console.log(`\nDraft ${id.slice(0, 8)} [${app.status}]:`)
    console.log(`  validateDraftFacts → ${violation ?? 'CLEAN'}`)
    console.log(`  em dashes: ${emCount}  |  CV attached: ${hasCVAttached}  |  GitHub: ${hasGitHub}  |  LinkedIn: ${hasLinkedIn}`)
  }

  await client.end()
  process.exit(0)
}

main().catch(e => { console.error(e); process.exit(1) })
