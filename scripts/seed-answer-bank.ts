/**
 * Seeds default answer bank entries for ATS form filling.
 * Keys that are already set in the DB are NOT overwritten.
 *
 * Run: tsx --env-file=.env.local scripts/seed-answer-bank.ts
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { profile } from '../lib/db/schema'

// Defaults — only written if the key does not already have a value
const DEFAULTS: Record<string, string> = {
  // Work authorization
  work_authorization:      'Yes',          // authorized to work (contractor/EOR model)
  us_work_authorization:   'No',           // Turkey, not US
  eu_work_authorization:   'No',           // Turkey not in EU

  // EEO — prefer not to disclose
  eeo_race:                'Prefer not to disclose',
  eeo_gender:              'Prefer not to disclose',
  eeo_veteran:             'I am not a veteran',
  eeo_disability:          'I do not have a disability',

  // Ask on first use (leave empty so filler prompts user)
  visa_sponsorship_needed:  '',
  relocation_willing:       '',
  earliest_start_date:      '',
  english_level:            '',
  notice_period:            '',
  salary_expectations:      '',
  heard_about:              '',
  location_timezone:        '',
}

async function main() {
  const client = postgres(process.env.DATABASE_URL!, { max: 1 })
  const db = drizzle(client)

  const rows = await db.select({ id: profile.id, answer_bank: profile.answer_bank }).from(profile).limit(1)
  if (!rows[0]) {
    console.error('No profile found — run seed-profile.ts first')
    await client.end()
    process.exit(1)
  }

  const existing = (rows[0].answer_bank ?? {}) as Record<string, string>
  const merged: Record<string, string> = { ...DEFAULTS, ...existing } // existing wins over defaults

  await db.update(profile).set({ answer_bank: merged })

  const added = Object.keys(DEFAULTS).filter(k => !(k in existing))
  console.log(`Answer bank updated. Added ${added.length} new keys: ${added.join(', ') || '(none)'}`)
  console.log(`Total keys: ${Object.keys(merged).length}`)

  await client.end()
}

main().catch(err => { console.error(err); process.exit(1) })
