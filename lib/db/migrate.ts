import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import path from 'path'

async function main() {
  const client = postgres(process.env.DATABASE_URL!, { max: 1 })
  const db = drizzle(client)
  await migrate(db, { migrationsFolder: path.join(process.cwd(), 'drizzle') })
  await client.end()
  console.log('Migrations complete')
}

main().catch(err => { console.error(err); process.exit(1) })
