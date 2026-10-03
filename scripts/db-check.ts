import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { sql } from 'drizzle-orm'

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL not set')
    process.exit(1)
  }

  // Transform Railway-internal host to public proxy (same as rerun-resolver.ts).
  // Scripts run locally and cannot reach postgres.railway.internal; the public
  // proxy at tokaido.proxy.rlwy.net:34299 requires SSL.
  const rawUrl = process.env.DATABASE_URL
  const dbUrl = rawUrl
    .replace('postgres.railway.internal:5432', 'tokaido.proxy.rlwy.net:34299')
    .replace('@postgres.railway.internal', '@tokaido.proxy.rlwy.net:34299')

  const needsSsl  = !dbUrl.includes('railway.internal')
  const urlKind   = dbUrl === rawUrl ? 'as-is' : 'internal→proxy'
  console.log(`Connecting (${urlKind}, ssl=${needsSsl ? 'require' : 'off'})...`)

  const client = postgres(dbUrl, { max: 1, ssl: needsSsl ? 'require' : false })
  const db = drizzle(client)

  try {
    const ping = await db.execute(sql`SELECT 1 AS ping`)
    console.log('Connection OK:', JSON.stringify(ping[0]))

    const counts = await db.execute(sql`
      SELECT
        (SELECT count(*) FROM jobs)        AS jobs,
        (SELECT count(*) FROM job_scores)  AS scores,
        (SELECT count(*) FROM companies)   AS companies,
        (SELECT count(*) FROM applications) AS applications,
        (SELECT count(*) FROM jobs WHERE status = 'queued') AS queued
    `)
    const c = counts[0] as Record<string, string | number>
    console.log('\nRow counts (read-only):')
    console.log(`  jobs:         ${c.jobs}`)
    console.log(`  job_scores:   ${c.scores}`)
    console.log(`  companies:    ${c.companies}`)
    console.log(`  applications: ${c.applications}`)
    console.log(`  queued:       ${c.queued}`)
  } catch (e: unknown) {
    const msg  = e instanceof Error ? e.message : String(e)
    const code = (e as { code?: string }).code
    console.error('Query error', code ? `[${code}]` : '', '-', msg)
    process.exit(1)
  }
  await client.end()
}

main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exit(1) })
