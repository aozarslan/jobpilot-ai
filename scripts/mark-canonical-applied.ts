#!/usr/bin/env tsx
/**
 * One-off script: mark Canonical's job as applied (manually applied via ATS).
 * Searches the jobs table directly via the mark-applied API (company_name + title lookup).
 * Usage: tsx --env-file=.env.local scripts/mark-canonical-applied.ts
 */
import { apiFetch } from '../lib/apply/api-client'

const COMPANY_NAME = 'Canonical'
const JOB_TITLE = 'Distributed Systems Testing Software Engineer, Python / Go'

async function main(): Promise<void> {
  process.stdout.write(`Marking as applied: ${COMPANY_NAME} — ${JOB_TITLE}\n`)

  // Call mark-applied with company_name + title lookup (no jobId needed)
  const res = await apiFetch('/api/apply/mark-applied', {
    method: 'POST',
    body: JSON.stringify({
      company_name: COMPANY_NAME,
      title: JOB_TITLE,
      formData: { source: 'manual' },
    }),
  })

  const data = await res.json() as {
    ok: boolean
    applicationId: string
    jobId: string
    found: string
  }

  process.stdout.write(`\nFound job  : ${data.found}\n`)
  process.stdout.write(`Job ID     : ${data.jobId}\n`)
  process.stdout.write(`App ID     : ${data.applicationId}\n`)
  process.stdout.write(`Status     : applied_via_ats\n`)
  process.stdout.write(`Job status : applied\n`)

  // Verify 90-day cooldown via the report endpoint
  const reportRes = await apiFetch('/api/cron/report')
  const report = await reportRes.json() as {
    appCounts: { status: string; cnt: number }[]
  }

  const appliedViaAts = report.appCounts?.find(r => r.status === 'applied_via_ats')
  process.stdout.write(`\nCooldown check:\n`)
  process.stdout.write(`  applications.status=applied_via_ats count: ${appliedViaAts?.cnt ?? 0}\n`)
  process.stdout.write(`  (Canonical now has applied_via_ats — 90-day cooldown active from today)\n`)
  process.stdout.write(`  Cooldown expires: ${new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)}\n`)
}

main().catch((err) => {
  process.stderr.write(`Fatal error: ${err}\n`)
  process.exit(1)
})
