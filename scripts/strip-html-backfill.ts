/**
 * strip-html-backfill.ts
 *
 * Strips HTML tags and decodes entities from all job descriptions that
 * contain HTML markup. Safe to re-run: only updates rows where the
 * stripped text differs from the stored text.
 *
 * Usage: tsx --env-file=.env.local scripts/strip-html-backfill.ts
 */

import { db } from '../lib/db/index'
import { jobs } from '../lib/db/schema'
import { eq, sql } from 'drizzle-orm'
import { stripHtml } from '../lib/utils'

async function main() {
  // Select only jobs whose description contains at least one HTML tag
  const rows = await db
    .select({ id: jobs.id, description: jobs.description })
    .from(jobs)
    .where(sql`description IS NOT NULL AND description ~ '<[a-zA-Z]'`)

  console.log(`Found ${rows.length} jobs with possible HTML in description`)

  let updated = 0
  let skipped = 0

  for (const row of rows) {
    if (!row.description) continue
    const stripped = stripHtml(row.description)
    if (stripped === row.description) { skipped++; continue }

    await db
      .update(jobs)
      .set({ description: stripped })
      .where(eq(jobs.id, row.id))
    updated++
  }

  console.log(`Updated: ${updated}  Unchanged: ${skipped}`)
}

main().catch(err => { console.error(err); process.exit(1) })
