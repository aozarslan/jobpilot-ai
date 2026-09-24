/**
 * Run Drizzle migrations using the public Railway proxy URL.
 * Use when the internal railway URL is not accessible (e.g. from local machine).
 *
 * Run: railway run --service web npx tsx scripts/migrate-public.ts
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import path from 'path'

const rawUrl = process.env.DATABASE_URL ?? ''
const publicUrl = rawUrl
  .replace('postgres.railway.internal:5432', 'tokaido.proxy.rlwy.net:34299')
  .replace('@postgres.railway.internal', '@tokaido.proxy.rlwy.net:34299')

const client = postgres(publicUrl, { max: 1, ssl: 'require' })
const db = drizzle(client)

async function main() {
  console.log('Running migrations...')
  await migrate(db, { migrationsFolder: path.join(process.cwd(), 'drizzle') })
  console.log('Migrations complete')
  await client.end()
  process.exit(0)
}

main().catch(e => { console.error(e); process.exit(1) })
