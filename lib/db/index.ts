import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import * as schema from './schema'

const queryClient = postgres(process.env.DATABASE_URL!, {
  max: 10,
  connect_timeout: 10,   // fail fast if DB is unreachable
  idle_timeout: 30,
})
export const db = drizzle(queryClient, { schema })
export { schema }
