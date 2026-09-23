/**
 * Add companies that use SmartRecruiters, Workable, or Recruitee.
 * Also fixes Hugging Face (was greenhouse, is actually workable).
 * Safe to re-run: uses onConflictDoUpdate on name.
 */
import 'dotenv/config'
import { db } from '../lib/db'
import { companies } from '../lib/db/schema'
import { sql } from 'drizzle-orm'

const NEW_COMPANIES = [
  // ─── Workable (apply.workable.com/{slug}) ──────────────────────────────────
  { name: 'Hugging Face',     domain: 'huggingface.co',   careers_url: 'https://apply.workable.com/huggingface', ats_type: 'workable', ats_board_token: 'huggingface',   country: 'US', is_turkish: false, is_active: true,  notes: 'Remote-first AI company (fixed: was greenhouse)' },
  { name: 'Marti Technologies', domain: 'marti.tech',      careers_url: 'https://apply.workable.com/marti-tech', ats_type: 'workable', ats_board_token: 'marti-tech',    country: 'TR', is_turkish: true,  is_active: true,  notes: 'Turkish micro-mobility startup' },
  { name: 'Armut',             domain: 'armut.com',        careers_url: 'https://apply.workable.com/armut',       ats_type: 'workable', ats_board_token: 'armut',         country: 'TR', is_turkish: true,  is_active: true,  notes: 'Turkish service marketplace' },
  { name: 'Jotform',           domain: 'jotform.com',      careers_url: 'https://apply.workable.com/jotform',    ats_type: 'workable', ats_board_token: 'jotform',       country: 'TR', is_turkish: true,  is_active: true,  notes: 'Online form builder, ~200M users, remote-friendly' },
  { name: 'Otta',              domain: 'otta.com',          careers_url: 'https://apply.workable.com/otta',       ats_type: 'workable', ats_board_token: 'otta',          country: 'GB', is_turkish: false, is_active: true,  notes: 'Job platform (EU-friendly remote)' },
  { name: 'Typeform',          domain: 'typeform.com',     careers_url: 'https://apply.workable.com/typeform',   ats_type: 'workable', ats_board_token: 'typeform',      country: 'ES', is_turkish: false, is_active: true,  notes: 'Form/survey SaaS, EMEA-friendly' },
  { name: 'Brevo',             domain: 'brevo.com',        careers_url: 'https://apply.workable.com/brevo',      ats_type: 'workable', ats_board_token: 'brevo',         country: 'FR', is_turkish: false, is_active: true,  notes: 'Email marketing SaaS (ex-Sendinblue), EMEA' },

  // ─── Recruitee ({slug}.recruitee.com) ─────────────────────────────────────
  { name: 'Bionluk',           domain: 'bionluk.com',      careers_url: 'https://bionluk.recruitee.com',         ats_type: 'recruitee', ats_board_token: 'bionluk',      country: 'TR', is_turkish: true,  is_active: true,  notes: 'Turkish freelance marketplace' },
  { name: 'Kolektif House',    domain: 'kolektifhouse.co', careers_url: 'https://kolektifhouse.recruitee.com',   ats_type: 'recruitee', ats_board_token: 'kolektifhouse', country: 'TR', is_turkish: true,  is_active: true,  notes: 'Turkish coworking/startup ecosystem' },
  { name: 'Alotech',           domain: 'alotechgroup.com', careers_url: 'https://alotech.recruitee.com',         ats_type: 'recruitee', ats_board_token: 'alotech',      country: 'TR', is_turkish: true,  is_active: true,  notes: 'Turkish cloud contact center/CCaaS' },
  { name: 'Teamwork.com',      domain: 'teamwork.com',     careers_url: 'https://teamwork.recruitee.com',        ats_type: 'recruitee', ats_board_token: 'teamwork',     country: 'IE', is_turkish: false, is_active: true,  notes: 'Project management SaaS, EMEA-friendly' },

  // ─── SmartRecruiters (api.smartrecruiters.com/v1/companies/{id}/postings) ──
  { name: 'SAP',               domain: 'sap.com',          careers_url: 'https://jobs.sap.com',                  ats_type: 'smartrecruiters', ats_board_token: 'SAP',         country: 'DE', is_turkish: false, is_active: true,  notes: 'Hires engineers globally; Turkey offices' },
  { name: 'Booking.com',       domain: 'booking.com',      careers_url: 'https://careers.booking.com',           ats_type: 'smartrecruiters', ats_board_token: 'Bookingcom', country: 'NL', is_turkish: false, is_active: true,  notes: 'Remote-friendly engineering roles' },
  { name: 'Zalando',           domain: 'zalando.com',      careers_url: 'https://jobs.zalando.com',               ats_type: 'smartrecruiters', ats_board_token: 'Zalando',    country: 'DE', is_turkish: false, is_active: true,  notes: 'EU e-commerce, remote-friendly' },
  { name: 'Paysera',           domain: 'paysera.com',      careers_url: 'https://www.paysera.com/v2/en/careers',  ats_type: 'smartrecruiters', ats_board_token: 'Paysera',    country: 'LT', is_turkish: false, is_active: true,  notes: 'EU fintech, remote-friendly' },
  { name: 'Veeam',             domain: 'veeam.com',        careers_url: 'https://careers.veeam.com',              ats_type: 'smartrecruiters', ats_board_token: 'Veeam',      country: 'US', is_turkish: false, is_active: true,  notes: 'Data backup/recovery, EMEA remote' },
]

async function main() {
  console.log(`Adding/updating ${NEW_COMPANIES.length} companies...`)
  let added = 0
  let updated = 0

  for (const c of NEW_COMPANIES) {
    const result = await db.insert(companies)
      .values(c)
      .onConflictDoUpdate({
        target: companies.name,
        set: {
          ats_type: c.ats_type,
          ats_board_token: c.ats_board_token,
          is_active: c.is_active,
          notes: c.notes,
        },
      })
      .returning({ id: companies.id, name: companies.name })

    if (result[0]) {
      console.log(`  ✓ ${c.name} (${c.ats_type}/${c.ats_board_token})`)
      // Can't easily tell insert vs update here, just count
      added++
    }
  }

  console.log(`\nDone: ${added} companies processed.`)

  // Report companies by ATS type
  const [byAts] = await Promise.all([
    db.select({ ats_type: companies.ats_type, count: sql<number>`count(*)::int` })
      .from(companies)
      .where(sql`is_active = true AND ats_board_token IS NOT NULL`)
  ])
  // Can't groupBy cleanly without import, just query total
  const total = await db.select({ n: sql<number>`count(*)::int` }).from(companies)
  console.log(`\nTotal companies in DB: ${total[0].n}`)
}

main().catch(err => { console.error(err); process.exit(1) })
