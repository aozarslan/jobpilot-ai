/**
 * Reads the designed CV PDF and stores it as the 'tr' variant in cv_versions.
 * Run: tsx --env-file=.env.local scripts/store-cv-tr.ts <path-to-pdf>
 * e.g.: tsx --env-file=.env.local scripts/store-cv-tr.ts ../Ali_Ozarslan_CV_Designed_2026.pdf
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { cv_versions } from '../lib/db/schema'
import { eq, desc } from 'drizzle-orm'
import * as fs from 'fs'
import * as path from 'path'

async function main() {
  const pdfPath = process.argv[2]
  if (!pdfPath) {
    console.error('Usage: tsx --env-file=.env.local scripts/store-cv-tr.ts <path-to-pdf>')
    process.exit(1)
  }

  const absPath = path.resolve(pdfPath)
  if (!fs.existsSync(absPath)) {
    console.error('File not found:', absPath)
    process.exit(1)
  }

  const pdfBuffer = fs.readFileSync(absPath)
  const filename = `Ali_Ozarslan_CV_TR.pdf`

  const client = postgres(process.env.DATABASE_URL!, { max: 1 })
  const db = drizzle(client)

  // Get next version number
  const existing = await db
    .select({ version: cv_versions.version })
    .from(cv_versions)
    .where(eq(cv_versions.variant, 'tr'))
    .orderBy(desc(cv_versions.version))
    .limit(1)

  const nextVersion = existing[0] ? existing[0].version + 1 : 1

  const inserted = await db.insert(cv_versions).values({
    variant: 'tr',
    version: nextVersion,
    pdf_data: pdfBuffer,
    filename,
    approved: true,
  }).returning({ id: cv_versions.id })

  console.log(`Stored tr CV variant v${nextVersion}, id: ${inserted[0].id}, size: ${(pdfBuffer.length / 1024).toFixed(1)}KB`)
  await client.end()
}

main().catch(err => { console.error(err); process.exit(1) })
