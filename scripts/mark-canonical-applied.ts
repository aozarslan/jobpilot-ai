#!/usr/bin/env tsx
/**
 * One-off script: mark Canonical's queued job as applied (manually applied via ATS).
 * Usage: tsx --env-file=.env.local scripts/mark-canonical-applied.ts
 */
import { getQueue, markApplied } from '../lib/apply/api-client'

async function main(): Promise<void> {
  const { jobs } = await getQueue()
  const job = jobs.find(j => j.company_name.toLowerCase().includes('canonical'))

  if (!job) {
    process.stderr.write('ERROR: No Canonical job found in the queue.\n')
    process.exit(1)
  }

  process.stdout.write(`Found: ${job.company_name} — ${job.title} (id: ${job.id})\n`)

  try {
    await markApplied(job.id, { source: 'manual', applied_date: new Date().toISOString().slice(0, 10) })
    process.stdout.write(`SUCCESS: Job ${job.id} (${job.company_name}) marked as applied.\n`)
  } catch (err) {
    process.stderr.write(`ERROR: Failed to mark applied: ${err}\n`)
    process.exit(1)
  }
}

main().catch((err) => {
  process.stderr.write(`Fatal error: ${err}\n`)
  process.exit(1)
})
