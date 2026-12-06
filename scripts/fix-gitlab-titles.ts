/**
 * One-off: revert two GitLab ATS jobs whose titles were incorrectly stripped
 * by dedup-titles.ts (the script mistook "Role, Team: Specialization" for a
 * "CompanyName: Title" aggregator prefix).
 *
 * Run: tsx --env-file=.env.local scripts/fix-gitlab-titles.ts
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../lib/db/schema'
import { eq, and } from 'drizzle-orm'

function getDbUrl(): string {
  const raw = process.env.DATABASE_URL ?? ''
  const pub = process.env.DATABASE_PUBLIC_URL ?? ''
  if (!raw.includes('railway.internal')) return raw || pub
  if (pub) return pub
  const h = process.env.RAILWAY_TCP_PROXY_DOMAIN, p = process.env.RAILWAY_TCP_PROXY_PORT
  const u = process.env.PGUSER, pw = process.env.PGPASSWORD, db = process.env.PGDATABASE
  if (h && p && u && pw && db) return `postgresql://${u}:${encodeURIComponent(pw)}@${h}:${p}/${db}`
  console.error('DATABASE_URL is internal; run via: railway run --service Postgres -- npx tsx scripts/fix-gitlab-titles.ts')
  process.exit(1)
}
const dbUrl = getDbUrl()
const client = postgres(dbUrl, { max: 1, ssl: 'require' })
const db = drizzle(client, { schema })
const { jobs } = schema

async function main() {
  const fixes = [
    {
      company_name: 'GitLab',
      wrong_title: 'Repository Management',
      correct_title: 'Senior Frontend Engineer (Vue), Create: Repository Management',
    },
    {
      company_name: 'GitLab',
      wrong_title: 'Nonlinear Productivity',
      correct_title: 'Staff Backend Engineer, Architecture Engineering: Nonlinear Productivity',
    },
  ]

  for (const fix of fixes) {
    const rows = await db
      .select({ id: jobs.id, source: jobs.source, status: jobs.status })
      .from(jobs)
      .where(and(eq(jobs.company_name, fix.company_name), eq(jobs.title, fix.wrong_title)))

    if (rows.length === 0) {
      console.log(`NOT FOUND — ${fix.company_name} "${fix.wrong_title}" (already fixed or renamed)`)
      continue
    }

    for (const row of rows) {
      await db.update(jobs)
        .set({ title: fix.correct_title })
        .where(eq(jobs.id, row.id))
      console.log(`FIXED [${row.source}] ${fix.company_name}: "${fix.wrong_title}" → "${fix.correct_title}"`)
    }
  }

  console.log('\nDone.')
  await client.end()
}

main().catch(e => { console.error(e); process.exit(1) })
