/**
 * turkish-stats.ts
 *
 * Report how many Turkish-company jobs pass the pre-filter, with examples.
 * Run: railway run npx tsx scripts/turkish-stats.ts
 */

import { db } from '../lib/db/index'
import { jobs, companies } from '../lib/db/schema'
import { eq } from 'drizzle-orm'
import { passesPreFilter } from '../lib/jobs/classify'

type JobRow = {
  id: string
  title: string
  company_name: string
  location: string | null
  remote_eligible: boolean | null
  posted_at: Date | null
  status: string | null
}

/**
 * Return the label of the first rule that rejects a job, or null if it passes.
 */
function failReason(job: JobRow): string | null {
  if (job.remote_eligible === false) return 'remote_no'

  const t = job.title.toLowerCase()

  const ENGINEERING_RE =
    /\b(software|engineer|developer|programmer|devops|sre|site reliability|platform|backend|front.?end|full.?stack|fullstack|mobile|ios|android|infrastructure|cloud|data engineer|ml engineer|machine learning|ai engineer|computer vision|nlp|security engineer|embedded)\b/i
  if (!ENGINEERING_RE.test(t)) return 'not_engineering'

  const NON_ENG_RE =
    /\b(sales engineer|solutions engineer|customer engineer|support engineer|account executive|account manager|marketing|designer\b|product manager|product owner|customer success|customer support|recruiter|talent acquisition|legal|finance|accounting|hr\b|people ops|content|copywriter|business analyst)\b/i
  if (NON_ENG_RE.test(t)) return 'not_engineering'

  const TOO_SENIOR_RE =
    /\b(staff\b|principal\b|lead\b|head of|director|vp\b|vice president|manager\b|chief\b|architect\b)\b/i
  if (TOO_SENIOR_RE.test(t)) return 'too_senior'

  if (job.posted_at) {
    const cutoff = new Date()
    cutoff.setDate(cutoff.getDate() - 30)
    if (job.posted_at < cutoff) return 'too_old'
  }

  return null
}

async function main() {
  // Query all jobs from Turkish companies
  const rows = await db
    .select({
      id:               jobs.id,
      title:            jobs.title,
      company_name:     jobs.company_name,
      location:         jobs.location,
      remote_eligible:  jobs.remote_eligible,
      posted_at:        jobs.posted_at,
      status:           jobs.status,
    })
    .from(jobs)
    .innerJoin(companies, eq(jobs.company_id, companies.id))
    .where(eq(companies.is_turkish, true))

  console.log(`\nTotal Turkish-company jobs found: ${rows.length}`)

  const passing: JobRow[] = []
  const failing: Array<{ job: JobRow; reason: string }> = []

  for (const row of rows) {
    const job: JobRow = {
      id:              row.id,
      title:           row.title,
      company_name:    row.company_name,
      location:        row.location ?? null,
      remote_eligible: row.remote_eligible ?? null,
      posted_at:       row.posted_at ?? null,
      status:          row.status ?? null,
    }

    const passes = passesPreFilter({
      title:           job.title,
      remote_eligible: job.remote_eligible,
      posted_at:       job.posted_at,
    })

    if (passes) {
      passing.push(job)
    } else {
      const reason = failReason(job) ?? 'unknown'
      failing.push({ job, reason })
    }
  }

  console.log(`\nPASS: ${passing.length}`)
  console.log(`FAIL: ${failing.length}`)

  // ---- 10 that PASS ----
  console.log('\n--- First 10 that PASS pre-filter ---')
  const passExamples = passing.slice(0, 10)
  if (passExamples.length === 0) {
    console.log('  (none)')
  } else {
    passExamples.forEach((j, i) => {
      console.log(
        `  ${i + 1}. [${j.status ?? 'n/a'}] "${j.title}" @ ${j.company_name}` +
        ` | location: ${j.location ?? 'null'}` +
        ` | remote_eligible: ${j.remote_eligible}`
      )
    })
  }

  // ---- 10 that FAIL ----
  console.log('\n--- First 10 that FAIL pre-filter ---')
  const failExamples = failing.slice(0, 10)
  if (failExamples.length === 0) {
    console.log('  (none)')
  } else {
    failExamples.forEach(({ job: j, reason }, i) => {
      console.log(
        `  ${i + 1}. [${reason}] "${j.title}" @ ${j.company_name}` +
        ` | location: ${j.location ?? 'null'}` +
        ` | remote_eligible: ${j.remote_eligible}`
      )
    })
  }

  console.log()
  process.exit(0)
}

main().catch((err) => {
  console.error('Fatal error:', err)
  process.exit(1)
})
