import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { sql } from 'drizzle-orm'

async function main() {
  const dbUrl = process.env.DATABASE_URL

  if (!dbUrl) {
    console.error('DATABASE_URL not set in .env.local')
    process.exit(1)
  }

  // Scripts run locally and cannot reach Railway-internal hosts.
  // Set DATABASE_URL to your DATABASE_PUBLIC_URL from the Railway dashboard
  // (Variables → Postgres service → DATABASE_PUBLIC_URL).
  if (dbUrl.includes('railway.internal')) {
    console.error(
      'DATABASE_URL points to a Railway-internal host (*.railway.internal).\n' +
      'Local scripts cannot reach it.\n' +
      'Fix: set DATABASE_URL=<value of DATABASE_PUBLIC_URL> in .env.local'
    )
    process.exit(1)
  }

  // Public endpoint — SSL always required for Railway's public proxy.
  console.log('Connecting (ssl=require)...')
  const client = postgres(dbUrl, { max: 1, ssl: 'require' })
  const db = drizzle(client)

  try {
    const ping = await db.execute(sql`SELECT 1 AS ping`)
    console.log('Connection OK:', JSON.stringify(ping[0]))

    const counts = await db.execute(sql`
      SELECT
        (SELECT count(*) FROM jobs)         AS jobs,
        (SELECT count(*) FROM job_scores)   AS scores,
        (SELECT count(*) FROM companies)    AS companies,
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
