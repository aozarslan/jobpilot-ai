#!/usr/bin/env tsx
/**
 * Apply Assistant — local ATS form-filler.
 *
 * Usage:
 *   npm run apply                    — work through the scored queue
 *   npm run apply -- <url>           — apply to a specific job URL directly
 *
 * Supported ATSes for <url>: Greenhouse, Ashby, Lever, Workable, SmartRecruiters
 *
 * Requires .env.local with:
 *   APP_URL=https://web-production-bdedc.up.railway.app
 *   CRON_SECRET=<your secret>
 */
import * as fs from 'fs'
import * as path from 'path'
import type { Page } from 'playwright'
import { getBrowser, takeScreenshot, PROFILE_DIR } from '../lib/apply/browser'
import {
  getQueue,
  getCV,
  markApplied,
  saveAnswerBank,
  markJobIneligible,
  createJob,
} from '../lib/apply/api-client'
import type { ProfileData, QueueJob } from '../lib/apply/api-client'
import { ask, askConfirm, askReviewAction } from '../lib/apply/ask'
import { GreenhouseAdapter } from '../lib/apply/adapters/greenhouse'
import { AshbyAdapter } from '../lib/apply/adapters/ashby'
import { LeverAdapter } from '../lib/apply/adapters/lever'
import { WorkableAdapter } from '../lib/apply/adapters/workable'
import { SmartRecruitersAdapter } from '../lib/apply/adapters/smartrecruiters'
import { printApplicationKit } from '../lib/apply/filler'
import type { BaseAdapter, FillResult } from '../lib/apply/adapters/base'

// ── Pre-flight checks ─────────────────────────────────────────────────────────

if (!process.env.CRON_SECRET) {
  process.stderr.write('ERROR: CRON_SECRET is not set in .env.local\n')
  process.exit(1)
}
if (!process.env.APP_URL) {
  process.stderr.write('ERROR: APP_URL is not set in .env.local\n')
  process.exit(1)
}

// ── Adapters ──────────────────────────────────────────────────────────────────

const ADAPTERS: BaseAdapter[] = [
  new GreenhouseAdapter(),
  new AshbyAdapter(),
  new LeverAdapter(),
  new WorkableAdapter(),
  new SmartRecruitersAdapter(),
]

function detectAdapter(url: string): BaseAdapter | null {
  for (const adapter of ADAPTERS) {
    if (adapter.matches(url)) return adapter
  }
  return null
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function printFillSummary(result: {
  filled: Array<{ label: string; value: string; source: string }>
  asked: Array<{ label: string; value: string; source: string }>
  skipped: Array<{ label: string; reason: string }>
}): void {
  const G   = '\x1b[32m'  // green
  const Y   = '\x1b[33m'  // yellow
  const DIM = '\x1b[2m'   // dim
  const B   = '\x1b[1m'   // bold
  const R   = '\x1b[0m'   // reset

  const total = result.filled.length + result.asked.length + result.skipped.length
  if (total === 0) return

  process.stdout.write(`\n${B}  ── Fill Summary ──────────────────────────────────${R}\n`)

  for (const f of result.filled) {
    const src = f.source === 'profile' ? 'profile    ' :
                f.source === 'answer_bank' ? 'answer_bank' :
                f.source === 'generated' ? 'generated  ' : 'user_input '
    const val = f.value.length > 55 ? f.value.slice(0, 55) + '…' : f.value
    process.stdout.write(`${G}  ✓ [${src}]${R} ${f.label}${DIM}: ${val}${R}\n`)
  }
  for (const f of result.asked) {
    const val = f.value.length > 55 ? f.value.slice(0, 55) + '…' : f.value
    process.stdout.write(`${Y}  ? [user_input ]${R} ${f.label}${DIM}: ${val}${R}\n`)
  }
  for (const s of result.skipped) {
    process.stdout.write(`${DIM}  - [skipped     ] ${s.label} (${s.reason})${R}\n`)
  }

  process.stdout.write(`${B}  ─────────────────────────────────────────────────${R}\n`)
  process.stdout.write(
    `  ${G}${B}${result.filled.length} filled${R}` +
    `  ${Y}${B}${result.asked.length} asked${R}` +
    `  ${DIM}${result.skipped.length} skipped${R}\n`
  )
}

// ── Scrape job metadata from an ATS page ─────────────────────────────────────

async function scrapeJobMeta(
  page: Page,
  url: string
): Promise<{ title: string; company_name: string; description: string; location: string }> {
  // Extract company name and ATS-specific patterns from URL
  let company_name = ''
  let title = ''
  let location = 'Remote'

  try {
    const parsed = new URL(url)
    const host  = parsed.hostname.toLowerCase()
    const parts = parsed.pathname.split('/').filter(Boolean)

    if (host.includes('lever.co'))        company_name = parts[0] ?? ''
    else if (host.includes('greenhouse')) company_name = parts[0] ?? ''
    else if (host.includes('ashbyhq'))    company_name = parts[0] ?? ''
    else if (host.includes('workable'))   company_name = parts[0] ?? ''
    else if (host.includes('smartrecruiters')) company_name = parts[0] ?? ''
  } catch { /* ignore */ }

  // Scrape from page DOM
  const dom = await page.evaluate(() => {
    const pageTitle = document.title ?? ''
    const h1 = document.querySelector('h1')?.textContent?.trim() ?? ''
    const h2 = document.querySelector('h2')?.textContent?.trim() ?? ''
    // Company name often in breadcrumb, nav, or subtitle
    const companyEl = document.querySelector(
      '[class*="company"], [class*="org-name"], nav [class*="name"], .company-name, [data-qa="lname"]'
    )
    const companyText = companyEl?.textContent?.trim() ?? ''
    // Description text (capped at 5000 chars)
    const bodyText = document.body?.innerText?.slice(0, 5000) ?? ''
    // Location hint
    const locEl = document.querySelector(
      '[class*="location"], [data-qa="location"], [class*="job-location"]'
    )
    const locationText = locEl?.textContent?.trim() ?? ''
    return { pageTitle, h1, h2, companyText, bodyText, locationText }
  }).catch(() => ({ pageTitle: '', h1: '', h2: '', companyText: '', bodyText: '', locationText: '' }))

  // Parse title: prefer h1, fall back to page title parsing
  title = dom.h1 ||
    dom.pageTitle.replace(/\s+[-–|]\s+.*$/, '').trim() ||
    dom.h2 ||
    'Unknown Title'

  // Parse company: DOM hint > URL slug (prettified)
  if (dom.companyText) {
    company_name = dom.companyText
  } else if (company_name) {
    // Prettify slug: 'my-company' → 'My Company'
    company_name = company_name.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
  }

  if (!company_name) company_name = 'Unknown Company'

  if (dom.locationText) location = dom.locationText

  return { title, company_name, description: dom.bodyText, location }
}

// ── Manual URL mode ────────────────────────────────────────────────────────────

async function processManualJob(
  manualUrl: string,
  profile: ProfileData,
  page: Page
): Promise<void> {
  process.stdout.write(`\n── Manual URL mode ────────────────────────────────────────────────\n`)
  process.stdout.write(`  URL: ${manualUrl}\n`)

  const adapter = detectAdapter(manualUrl)
  process.stdout.write(`  ATS: ${adapter?.name ?? '(unsupported — manual fill)'}\n`)

  // Navigate and scrape metadata
  process.stdout.write('  Loading page...\n')
  await page.goto(manualUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {
    process.stdout.write('  Warning: page load timed out or failed.\n')
  })
  await page.waitForTimeout(1500)

  const meta = await scrapeJobMeta(page, manualUrl)

  // Let user confirm or correct scraped info
  process.stdout.write(`\n  Scraped:\n`)
  process.stdout.write(`    Title:   ${meta.title}\n`)
  process.stdout.write(`    Company: ${meta.company_name}\n`)
  process.stdout.write(`    Location: ${meta.location}\n`)

  const titleInput    = await ask(`  Job title    [Enter = "${meta.title}"]:`)
  const companyInput  = await ask(`  Company name [Enter = "${meta.company_name}"]:`)
  const locationInput = await ask(`  Location     [Enter = "${meta.location}"]:`)

  const title        = titleInput   || meta.title
  const company_name = companyInput || meta.company_name
  const location     = locationInput || meta.location

  // Create/score job via API
  process.stdout.write('\n  Creating job record + scoring...\n')
  let jobInfo
  try {
    jobInfo = await createJob({
      url:          manualUrl,
      title,
      company_name,
      description:  meta.description,
      location,
    })
  } catch (err) {
    process.stdout.write(`  Error creating job: ${err}\n`)
    process.stdout.write('  Proceeding without score.\n')
    jobInfo = null
  }

  // Show score
  const G = '\x1b[32m', Y = '\x1b[33m', R = '\x1b[31m', DIM = '\x1b[2m', B = '\x1b[1m', RESET = '\x1b[0m'
  if (jobInfo) {
    const score = jobInfo.fit_score ?? '?'
    const elig  = jobInfo.eligible_from_turkey ?? 'unknown'
    const color = typeof score === 'number' && score >= 70 ? G : typeof score === 'number' && score >= 50 ? Y : R
    process.stdout.write(`\n  ${B}Score: ${color}${score}${RESET}${B}  Eligible: ${elig}${RESET}\n`)
    if (jobInfo.reason) process.stdout.write(`  ${DIM}${jobInfo.reason}${RESET}\n`)
    if (jobInfo.red_flags?.length) process.stdout.write(`  ${R}Red flags: ${jobInfo.red_flags.join(', ')}${RESET}\n`)
    if (jobInfo.existing) process.stdout.write(`  ${DIM}(existing job record — score already in DB)${RESET}\n`)
  }

  const jobId = jobInfo?.jobId ?? `manual-${Date.now()}`
  const cvVariant: 'global' | 'tr' = 'global'

  // Canary warning
  if (jobInfo?.ai_canary) {
    process.stdout.write(`\n  ⚠  CANARY TRAP DETECTED: "${jobInfo.canary_snippet}"\n`)
    const proceed = await askConfirm('  This job has an AI canary. Fill anyway?')
    if (!proceed) { process.stdout.write('  Skipped (canary).\n'); return }
  }

  // Fetch CV
  process.stdout.write(`\n  Fetching CV (${cvVariant})...\n`)
  let cvPath: string
  try {
    const cvBuf = await getCV(cvVariant)
    const cvFilename = 'Ali_Ozarslan_CV.pdf'
    cvPath = path.join(PROFILE_DIR, cvFilename)
    fs.writeFileSync(cvPath, cvBuf)
    process.stdout.write(`  CV saved to ${cvPath}\n`)
  } catch (err) {
    process.stdout.write(`  Failed to fetch CV: ${err}\n  Skipping.\n`)
    return
  }

  // Build a minimal QueueJob for the adapter
  const queueJob: QueueJob = {
    id:                   jobId,
    company_name,
    title,
    location,
    direct_apply_url:     manualUrl,
    apply_url:            manualUrl,
    source:               'manual',
    cv_variant:           cvVariant,
    ai_canary:            jobInfo?.ai_canary ?? false,
    canary_snippet:       jobInfo?.canary_snippet ?? null,
    fit_score:            jobInfo?.fit_score ?? null,
    eligible_from_turkey: jobInfo?.eligible_from_turkey ?? null,
    hires_emea_evidence:  null,
    draft_cover_letter:   null,
    draft_email_body:     null,
  }

  // Run adapter or manual kit
  const formData: Record<string, string> = {}

  if (!adapter) {
    process.stdout.write(`\n  Unsupported ATS — fill manually in the browser.\n`)
    process.stdout.write(printApplicationKit(profile, profile.answer_bank, null))
    process.stdout.write('\n')
  } else {
    process.stdout.write(`\n  Using ${adapter.name} adapter...\n`)

    let fillResult: FillResult
    try {
      fillResult = await adapter.fill(page, queueJob, profile, profile.answer_bank, cvPath, null)
    } catch (err) {
      process.stdout.write(`  Adapter error: ${err}\n`)
      fillResult = { filled: [], asked: [], skipped: [{ label: 'all', reason: String(err) }], answerBankUpdates: {} }
    }

    if (fillResult.residencyCheckFailed) {
      const { question, options } = fillResult.residencyCheckFailed
      process.stdout.write(`\n${R}  ✗ JOB INELIGIBLE — Turkey not in hiring locations${RESET}\n`)
      process.stdout.write(`${R}  Question: "${question}"${RESET}\n`)
      process.stdout.write(`${R}  Options: ${options.slice(0, 8).join(', ')}${RESET}\n`)
      try {
        await markJobIneligible(jobId, `Residency question: "${question}" — options: ${options.join(', ')}`)
        process.stdout.write(`  ✓ Marked ineligible in DB.\n`)
      } catch { /* non-fatal */ }
      return
    }

    printFillSummary(fillResult)

    if (fillResult.aiPolicyDetected) {
      process.stdout.write(`\n${R}  ⛔ AI NOT ALLOWED — write open-ended answers yourself.${RESET}\n`)
    }

    if (Object.keys(fillResult.answerBankUpdates).length > 0) {
      try { await saveAnswerBank(fillResult.answerBankUpdates) } catch { /* non-fatal */ }
    }

    for (const f of [...fillResult.filled, ...fillResult.asked]) {
      formData[f.label] = f.value
    }
  }

  // Required-field audit
  let emptyRequired: string[] = []
  try {
    emptyRequired = await page.evaluate(() => {
      return ([...document.querySelectorAll('[required], [aria-required="true"]')] as HTMLInputElement[])
        .filter(el => !['hidden','submit','button'].includes(el.type) && !el.value?.trim())
        .map(el => {
          const lbl = el.id ? document.querySelector(`label[for="${el.id}"]`) : null
          const parent = el.closest('.field, .form-field, div')
          return ((lbl?.textContent ?? parent?.querySelector('label, p, strong')?.textContent ?? el.name ?? '?').trim().replace(/\s+/g, ' ')).slice(0, 70)
        })
        .filter(Boolean)
    })
  } catch { /* best-effort */ }

  if (emptyRequired.length > 0) {
    process.stdout.write(`\n${R}  ✗ REQUIRED FIELDS STILL EMPTY:${RESET}\n`)
    emptyRequired.forEach(f => process.stdout.write(`${R}    • ${f}${RESET}\n`))
  } else {
    process.stdout.write(`\n  ${G}✓ All detected required fields are filled.${RESET}\n`)
  }

  process.stdout.write('\n  Review the form in the browser. When ready:\n')
  process.stdout.write('    [s] I submitted it   [k] Skip this job   [q] Quit\n')
  const action = await askReviewAction()

  if (action === 'submitted') {
    if (emptyRequired.length > 0) {
      process.stdout.write(`\n${Y}  ⚠ Required fields still empty:${RESET}\n`)
      emptyRequired.forEach(f => process.stdout.write(`${Y}    • ${f}${RESET}\n`))
      const confirmed = await askConfirm('  Mark as submitted anyway?')
      if (!confirmed) { process.stdout.write('  Cancelled.\n'); return }
    }

    const dateStr = new Date().toISOString().slice(0, 10)
    const safeName = company_name.replace(/[^a-z0-9]/gi, '-').toLowerCase()
    const screenshotFilename = `${safeName}-${dateStr}.png`

    try {
      await takeScreenshot(page, screenshotFilename)
      process.stdout.write(`  Screenshot saved: apply-screenshots/${screenshotFilename}\n`)
    } catch { /* non-fatal */ }

    try {
      await markApplied(jobId, formData, screenshotFilename)
      process.stdout.write('  ✓ Marked as applied_via_ats in database.\n')
    } catch (err) {
      process.stdout.write(`  Warning: failed to mark applied: ${err}\n`)
    }
  } else if (action === 'skip') {
    process.stdout.write('  Skipped.\n')
  } else if (action === 'quit') {
    process.stdout.write('Quitting.\n')
    process.exit(0)  // finally block in main() will close the context
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  // Check for a URL argument: npm run apply -- https://...
  const manualUrl = process.argv.slice(2).find(a => /^https?:\/\//.test(a))

  process.stdout.write('Apply Assistant starting...\n')

  // Fetch queue + profile (profile is always returned even when queue is empty)
  process.stdout.write('Fetching queue from API...\n')
  const { jobs, profile } = await getQueue()

  // Ensure profile dir exists
  fs.mkdirSync(PROFILE_DIR, { recursive: true })

  // Start browser
  const context = await getBrowser()
  const page = await context.newPage()

  try {
    if (manualUrl) {
      await processManualJob(manualUrl, profile, page)
      process.stdout.write('\nDone.\n')
      return
    }

    if (jobs.length === 0) {
      process.stdout.write('Queue is empty — nothing to apply to.\n')
      return
    }

    process.stdout.write(`\nFound ${jobs.length} jobs in queue:\n`)
    jobs.forEach((job, i) => {
      process.stdout.write(`  ${i + 1}. ${job.company_name} — ${job.title} (score: ${job.fit_score})\n`)
    })

    for (let i = 0; i < jobs.length; i++) {
      const job = jobs[i]
      process.stdout.write(`\n─── [${i + 1}/${jobs.length}] ${job.company_name}: ${job.title} (score: ${job.fit_score}) ───\n`)

      // Get apply URL
      const applyUrl = job.direct_apply_url ?? job.apply_url
      if (!applyUrl) {
        process.stdout.write('  No apply URL found — skipping.\n')
        continue
      }
      process.stdout.write(`  URL: ${applyUrl}\n`)

      // Canary warning
      if (job.ai_canary) {
        process.stdout.write(`\n  ⚠  CANARY TRAP DETECTED: "${job.canary_snippet}"\n`)
        const proceed = await askConfirm('  This job has an AI canary. Fill anyway?')
        if (!proceed) {
          process.stdout.write('  Skipped (canary).\n')
          continue
        }
      }

      // Detect adapter
      const adapter = detectAdapter(applyUrl)

      // Fetch CV — save with professional filename (shown in ATS upload widget)
      process.stdout.write(`  Fetching CV (${job.cv_variant})...\n`)
      let cvPath: string
      try {
        const cvBuf = await getCV(job.cv_variant)
        const cvFilename = job.cv_variant === 'tr' ? 'Ali_Ozarslan_CV_TR.pdf' : 'Ali_Ozarslan_CV.pdf'
        cvPath = path.join(PROFILE_DIR, cvFilename)
        fs.writeFileSync(cvPath, cvBuf)
        process.stdout.write(`  CV saved to ${cvPath}\n`)
      } catch (err) {
        process.stdout.write(`  Failed to fetch CV: ${err}\n  Skipping.\n`)
        continue
      }

      // Run adapter (or show manual kit)
      const formData: Record<string, string> = {}

      if (!adapter) {
        process.stdout.write(`  Unsupported ATS for URL: ${applyUrl}\n`)
        process.stdout.write(`  Opening in browser — fill manually.\n`)
        process.stdout.write(printApplicationKit(profile, profile.answer_bank, job.draft_cover_letter))
        process.stdout.write('\n')
        await page.goto(applyUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {
          process.stdout.write('  Failed to navigate to URL.\n')
        })
      } else {
        process.stdout.write(`  Using ${adapter.name} adapter...\n`)

        let fillResult: FillResult
        try {
          fillResult = await adapter.fill(
            page,
            job,
            profile,
            profile.answer_bank,
            cvPath,
            job.draft_cover_letter
          )
        } catch (err) {
          process.stdout.write(`  Adapter error: ${err}\n`)
          fillResult = {
            filled: [],
            asked: [],
            skipped: [{ label: 'all', reason: String(err) }],
            answerBankUpdates: {},
          }
        }

        // Residency eligibility failure: job is geo-restricted
        if (fillResult.residencyCheckFailed) {
          const { question, options } = fillResult.residencyCheckFailed
          process.stdout.write(`\n\x1b[31m  ✗ JOB INELIGIBLE — geo-restricted (Turkey not in hiring locations)\x1b[0m\n`)
          process.stdout.write(`\x1b[31m  Question: "${question}"\x1b[0m\n`)
          process.stdout.write(`\x1b[31m  Options: ${options.slice(0, 8).join(', ')}\x1b[0m\n`)
          const evidence = `Residency question: "${question}" — options: ${options.join(', ')}`
          try {
            await markJobIneligible(job.id, evidence)
            process.stdout.write(`  ✓ Marked ineligible in DB.\n`)
          } catch (err) {
            process.stdout.write(`  Warning: failed to mark ineligible: ${err}\n`)
          }
          continue
        }

        printFillSummary(fillResult)

        // Show AI policy dashboard flag if detected
        if (fillResult.aiPolicyDetected) {
          process.stdout.write('\n\x1b[31m  ⛔ AI NOT ALLOWED — write open-ended answers yourself in the browser.\x1b[0m\n')
          process.stdout.write('\x1b[31m  (Use the browser to type your answers — the assistant left those fields empty.)\x1b[0m\n')
        }

        // Save any new answer bank entries
        if (Object.keys(fillResult.answerBankUpdates).length > 0) {
          try {
            await saveAnswerBank(fillResult.answerBankUpdates)
            process.stdout.write(`  Answer bank updated with ${Object.keys(fillResult.answerBankUpdates).length} new entries.\n`)
          } catch (err) {
            process.stdout.write(`  Warning: failed to save answer bank: ${err}\n`)
          }
        }

        // Build form data record
        for (const f of [...fillResult.filled, ...fillResult.asked]) {
          formData[f.label] = f.value
        }
      }

      // ── Required-field audit ───────────────────────────────────────────────
      // Scan the page for required inputs/selects/textareas that are still empty.
      let emptyRequired: string[] = []
      try {
        emptyRequired = await page.evaluate(() => {
          const fields = [
            ...document.querySelectorAll('[required], [aria-required="true"]'),
          ] as (HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement)[]
          return fields
            .filter(el => {
              if (el.type === 'hidden' || el.type === 'submit' || el.type === 'button') return false
              return !el.value?.trim()
            })
            .map(el => {
              const id = el.id
              const labelEl = id ? document.querySelector(`label[for="${id}"]`) : null
              const parent = el.closest('.field, .form-field, [class*="field"], [class*="question"], div')
              const text = (
                labelEl?.textContent ??
                parent?.querySelector('label, p, strong, b, h4, h5')?.textContent ??
                el.name ??
                '?'
              ).trim().replace(/\s+/g, ' ')
              return text.slice(0, 70)
            })
            .filter(Boolean)
        })
      } catch { /* best-effort */ }

      if (emptyRequired.length > 0) {
        process.stdout.write('\n\x1b[31m  ✗ REQUIRED FIELDS STILL EMPTY:\x1b[0m\n')
        emptyRequired.forEach(f => process.stdout.write(`\x1b[31m    • ${f}\x1b[0m\n`))
      } else {
        process.stdout.write('\n  \x1b[32m✓ All detected required fields are filled.\x1b[0m\n')
      }

      // ── User review prompt ────────────────────────────────────────────────
      process.stdout.write('\n  Review the form in the browser. When ready:\n')
      process.stdout.write('    [s] I submitted it   [k] Skip this job   [q] Quit\n')

      const action = await askReviewAction()

      if (action === 'submitted') {
        // Guard: require explicit confirmation if required fields are still empty
        if (emptyRequired.length > 0) {
          process.stdout.write('\n\x1b[33m  ⚠ The following required fields are still empty:\x1b[0m\n')
          emptyRequired.forEach(f => process.stdout.write(`\x1b[33m    • ${f}\x1b[0m\n`))
          const confirmed = await askConfirm('  Mark as submitted anyway?')
          if (!confirmed) {
            process.stdout.write('  Cancelled — go back and fill the missing fields.\n')
            process.stdout.write('    [s] I submitted it   [k] Skip this job   [q] Quit\n')
            const action2 = await askReviewAction()
            if (action2 === 'skip') { process.stdout.write('  Skipped.\n'); continue }
            if (action2 === 'quit') { process.stdout.write('Quitting.\n'); await context.close(); process.exit(0) }
            // 's' again means user went and filled them
          }
        }

        const dateStr = new Date().toISOString().slice(0, 10)
        const safeName = job.company_name.replace(/[^a-z0-9]/gi, '-').toLowerCase()
        const screenshotFilename = `${safeName}-${dateStr}.png`

        try {
          await takeScreenshot(page, screenshotFilename)
          process.stdout.write(`  Screenshot saved: apply-screenshots/${screenshotFilename}\n`)
        } catch (err) {
          process.stdout.write(`  Warning: screenshot failed: ${err}\n`)
        }

        try {
          await markApplied(job.id, formData, screenshotFilename)
          process.stdout.write('  ✓ Marked as applied_via_ats in database.\n')
        } catch (err) {
          process.stdout.write(`  Warning: failed to mark applied: ${err}\n`)
        }

      } else if (action === 'skip') {
        process.stdout.write('  Skipped.\n')
      } else if (action === 'quit') {
        process.stdout.write('Quitting.\n')
        await context.close()
        process.exit(0)
      }
    }
  } finally {
    await context.close()
  }

  process.stdout.write('\nDone.\n')
}

main().catch((err) => {
  process.stderr.write(`Fatal error: ${err}\n`)
  process.exit(1)
})
