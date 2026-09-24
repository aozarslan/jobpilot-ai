import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../lib/db/schema'
import { eq, sql } from 'drizzle-orm'

const rawUrl = process.env.DATABASE_URL ?? ''
const publicUrl = rawUrl
  .replace('postgres.railway.internal:5432', 'tokaido.proxy.rlwy.net:34299')
  .replace('@postgres.railway.internal', '@tokaido.proxy.rlwy.net:34299')
const client = postgres(publicUrl, { max: 1, ssl: 'require' })
const db = drizzle(client, { schema })

async function main() {
  const rows = await db.select({
    company: schema.jobs.company_name,
    n: sql<number>`count(*)::int`,
  }).from(schema.jobs)
    .where(eq(schema.jobs.source, 'smartrecruiters'))
    .groupBy(schema.jobs.company_name)
    .orderBy(sql`count(*) desc`)
  console.log('SR jobs by company:')
  for (const r of rows) console.log(`  ${r.company.padEnd(30)} ${r.n}`)
  await client.end()
  process.exit(0)
}
main().catch(e => { console.error(e); process.exit(1) })
