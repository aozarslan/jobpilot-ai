#!/usr/bin/env tsx
/**
 * Non-interactive adapter test.
 * Navigates to Greenhouse (Canonical) and Ashby (PostHog) forms, fills every
 * field it can from profile/answer-bank, logs a full field report, saves full-
 * page screenshots to ~/Desktop, and exits WITHOUT submitting anything.
 *
 * Usage:
 *   tsx --env-file=.env.local scripts/test-fill.ts
 */
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { chromium } from 'playwright'
import type { Page, Locator } from 'playwright'
import { apiFetch, getCV } from '../lib/apply/api-client'
import { matchFieldToProfile, matchFieldToAnswerBank } from '../lib/apply/filler'
import type { ProfileData } from '../lib/apply/api-client'

// ── Config ────────────────────────────────────────────────────────────────────

const PROFILE_DIR = path.join(process.cwd(), '.apply-profile')
const DESKTOP = path.join(os.homedir(), 'Desktop')

const TEST_JOBS = [
  {
    label: 'Greenhouse / Canonical',
    url: 'https://job-boards.greenhouse.io/canonical/jobs/2969042',
    type: 'greenhouse' as const,
  },
  {
    label: 'Ashby / Trigger.dev',
    url: 'https://jobs.ashbyhq.com/triggerdev/d1197ead-55d9-4a9c-b577-715ee20b732c',
    type: 'ashby' as const,
  },
  {
    // Platform.sh → rebranded as Upsun; Greenhouse via Remote Woman board
    label: 'Greenhouse / Upsun (Platform.sh) — Senior Analytics Engineer',
    url: 'https://job-boards.greenhouse.io/remotewoman/jobs/8659416002',
    type: 'greenhouse' as const,
  },
]

// ── Types ─────────────────────────────────────────────────────────────────────

type FieldResult =
  | { status: 'filled';    label: string; value: string; source: string }
  | { status: 'would-ask'; label: string; reason: string }
  | { status: 'skipped';   label: string; reason: string }

// ── Helpers ───────────────────────────────────────────────────────────────────

function log(msg: string): void { process.stdout.write(msg + '\n') }

async function getLabelText(page: Page, locator: Locator): Promise<string> {
  try {
    const ariaLabel = await locator.getAttribute('aria-label')
    if (ariaLabel?.trim()) return ariaLabel.trim()

    const id = await locator.getAttribute('id')
    if (id) {
      const labelEl = page.locator(`label[for="${id}"]`)
      if (await labelEl.count() > 0) return (await labelEl.first().innerText()).trim()
    }

    // Walk up the DOM looking for a label-like element (covers Greenhouse, Ashby, Lever, etc.)
    const parentLabel = await locator.evaluate((el: Element) => {
      const parent = el.closest('.field, .form-field, .application-field, [class*="field"], [class*="question"], [class*="form-item"], div')
      if (!parent) return ''
      // Try <label>, then any element with "label" in class
      const label = parent.querySelector('label, [class*="label"]')
      if (label?.textContent?.trim()) return label.textContent.trim()
      // Ashby uses <p> or <strong> as bold label text above inputs
      const p = parent.querySelector('p, strong, b, h3, h4, h5')
      if (p?.textContent?.trim()) return p.textContent.trim()
      return ''
    })
    if (parentLabel) return parentLabel.trim()

    // Fall back to placeholder only if nothing else found
    const placeholder = await locator.getAttribute('placeholder')
    if (placeholder?.trim()) return placeholder.trim()
  } catch { /* ignore */ }
  return ''
}

async function tryFill(locator: Locator, value: string): Promise<boolean> {
  try { await locator.fill(value); return true } catch { return false }
}

async function tryUploadFile(locator: Locator, filePath: string): Promise<boolean> {
  try { await locator.setInputFiles(filePath); return true } catch { return false }
}

function printReport(label: string, results: FieldResult[]): void {
  log(`\n${'─'.repeat(60)}`)
  log(`FIELD REPORT: ${label}`)
  log('─'.repeat(60))
  for (const r of results) {
    if (r.status === 'filled') {
      const val = r.value.length > 70 ? r.value.slice(0, 70) + '…' : r.value
      log(`  ✓ [${r.source.padEnd(11)}] ${r.label}`)
      log(`                   → "${val}"`)
    } else if (r.status === 'would-ask') {
      log(`  ? [would-ask   ] ${r.label} — ${r.reason}`)
    } else {
      log(`  - [skipped      ] ${r.label} — ${r.reason}`)
    }
  }
  log('')
  const filled   = results.filter(r => r.status === 'filled').length
  const wouldAsk = results.filter(r => r.status === 'would-ask').length
  const skipped  = results.filter(r => r.status === 'skipped').length
  log(`  Summary: ${filled} filled, ${wouldAsk} would-ask, ${skipped} skipped`)
  log('─'.repeat(60))
}

// ── Greenhouse fill (non-interactive) ─────────────────────────────────────────

async function fillGreenhouse(
  page: Page,
  profile: ProfileData,
  answerBank: Record<string, string>,
  cvPath: string,
): Promise<FieldResult[]> {
  const results: FieldResult[] = []

  await page.goto(TEST_JOBS[0].url, { waitUntil: 'domcontentloaded', timeout: 30000 })

  try {
    await page.waitForSelector('form, #application_form', { timeout: 15000 })
  } catch {
    results.push({ status: 'skipped', label: 'form', reason: 'Form did not load within 15s' })
    return results
  }

  // ── Known ID fields ─────────────────────────────────────────────────────────
  const idFields: Array<[string, string, string]> = [
    ['#first_name',               profile.first_name,   'First Name'],
    ['#last_name',                profile.last_name,    'Last Name'],
    ['#email',                    profile.email,        'Email'],
    ['#phone',                    profile.phone,        'Phone'],
    ['#job_application_location', profile.location,     'Location'],
    ['#linkedin_profile',         profile.linkedin_url, 'LinkedIn'],
  ]
  for (const [selector, value, label] of idFields) {
    if (!value) { results.push({ status: 'skipped', label, reason: 'Profile value empty' }); continue }
    const el = page.locator(selector)
    if (await el.count() === 0) { results.push({ status: 'skipped', label, reason: 'Field not found on page' }); continue }
    const ok = await tryFill(el, value)
    results.push(ok
      ? { status: 'filled', label, value, source: 'profile' }
      : { status: 'skipped', label, reason: 'fill() threw' })
  }

  // ── Resume upload ───────────────────────────────────────────────────────────
  const fileInputs = await page.locator('input[type="file"]').all()
  let resumeUploaded = false
  for (const fi of fileInputs) {
    const lbl = (await getLabelText(page, fi)).toLowerCase()
    if (lbl.includes('resume') || lbl.includes('cv')) {
      const ok = await tryUploadFile(fi, cvPath)
      results.push(ok
        ? { status: 'filled', label: 'Resume/CV', value: path.basename(cvPath), source: 'profile' }
        : { status: 'skipped', label: 'Resume/CV', reason: 'setInputFiles threw' })
      resumeUploaded = ok
      break
    }
  }
  if (!resumeUploaded && fileInputs.length === 1) {
    const ok = await tryUploadFile(fileInputs[0], cvPath)
    results.push(ok
      ? { status: 'filled', label: 'Resume/CV', value: path.basename(cvPath), source: 'profile' }
      : { status: 'skipped', label: 'Resume/CV', reason: 'Only file input — setInputFiles threw' })
  } else if (!resumeUploaded) {
    results.push({ status: 'skipped', label: 'Resume/CV', reason: 'No matching file input found' })
  }

  // ── Custom questions ────────────────────────────────────────────────────────
  const handledIds = new Set(['first_name','last_name','email','phone','job_application_location','linkedin_profile'])
  const inputs = await page.locator('input[type="text"], input[type="url"], input[type="number"], textarea').all()

  for (const input of inputs) {
    const id = await input.getAttribute('id')
    if (id && handledIds.has(id)) continue
    const inputType = await input.getAttribute('type') ?? 'text'
    if (['file','hidden','submit','button'].includes(inputType)) continue

    const labelText = await getLabelText(page, input)
    if (!labelText) continue

    // Profile match
    const profileVal = matchFieldToProfile(labelText, profile)
    if (profileVal) {
      const ok = await tryFill(input, profileVal)
      results.push(ok
        ? { status: 'filled', label: labelText, value: profileVal, source: 'profile' }
        : { status: 'skipped', label: labelText, reason: 'Profile match but fill() threw' })
      continue
    }

    // Answer bank match
    const abMatch = matchFieldToAnswerBank(labelText, answerBank)
    if (abMatch) {
      const ok = await tryFill(input, abMatch.value)
      results.push(ok
        ? { status: 'filled', label: labelText, value: abMatch.value, source: 'answer_bank' }
        : { status: 'skipped', label: labelText, reason: 'AB match but fill() threw' })
      continue
    }

    // Unknown
    const required = await input.getAttribute('required')
    const tagName = await input.evaluate((el: Element) => el.tagName.toLowerCase())
    const isTextarea = tagName === 'textarea'
    if (required !== null) {
      results.push({ status: 'would-ask', label: labelText, reason: isTextarea ? 'long-form required' : 'required short field' })
    } else {
      results.push({ status: 'skipped', label: labelText, reason: 'Unknown optional field' })
    }
  }

  // ── Dropdowns ──────────────────────────────────────────────────────────────
  const selects = await page.locator('select').all()
  for (const select of selects) {
    const labelText = await getLabelText(page, select)
    if (!labelText) continue
    const abMatch = matchFieldToAnswerBank(labelText, answerBank)
    if (abMatch) {
      try {
        await select.selectOption({ label: abMatch.value })
        results.push({ status: 'filled', label: labelText, value: abMatch.value, source: 'answer_bank' })
      } catch {
        results.push({ status: 'skipped', label: labelText, reason: 'AB match but selectOption threw' })
      }
      continue
    }
    const options = (await select.locator('option').allTextContents())
      .filter(o => o.trim() && !['--','select...','please select'].includes(o.trim().toLowerCase()))
    if (options.length > 0) {
      results.push({ status: 'would-ask', label: labelText, reason: `dropdown with ${options.length} options: ${options.slice(0,3).join(' / ')}…` })
    } else {
      results.push({ status: 'skipped', label: labelText, reason: 'No selectable options' })
    }
  }

  // ── Radio groups ───────────────────────────────────────────────────────────
  type RadioGroup = { name: string; labelText: string; options: string[] }
  let radioGroups: RadioGroup[] = []
  try {
    radioGroups = await page.evaluate(() => {
      const radios = document.querySelectorAll('input[type="radio"]')
      const groups: Record<string, RadioGroup> = {}
      for (const radio of radios) {
        const name = (radio as HTMLInputElement).name
        if (!name) continue
        if (!groups[name]) {
          const fieldset = radio.closest('fieldset')
          const legend = fieldset?.querySelector('legend')?.textContent?.trim() ?? ''
          const parentDiv = radio.closest('.field, .form-field, .question-field, div[class*="field"]')
          const label = parentDiv?.querySelector('label:not([for]),.label,h4,h5')?.textContent?.trim() ?? legend
          groups[name] = { name, labelText: label, options: [] }
        }
        const val = (radio as HTMLInputElement).value
        if (val) groups[name].options.push(val)
      }
      return Object.values(groups)
    })
  } catch { /* ignore */ }

  for (const group of radioGroups) {
    const { labelText, options } = group
    if (!labelText) continue
    const abMatch = matchFieldToAnswerBank(labelText, answerBank)
    if (abMatch) {
      const radio = page.locator(`input[type="radio"][name="${group.name}"][value="${abMatch.value}"]`)
      if (await radio.count() > 0) {
        try {
          await radio.first().check()
          results.push({ status: 'filled', label: labelText, value: abMatch.value, source: 'answer_bank' })
          continue
        } catch { /* ignore */ }
      }
    }
    results.push({ status: 'would-ask', label: labelText, reason: `radio group: ${options.slice(0,4).join(' / ')}` })
  }

  return results
}

// ── Ashby fill (non-interactive) ──────────────────────────────────────────────

async function fillAshby(
  page: Page,
  profile: ProfileData,
  answerBank: Record<string, string>,
  cvPath: string,
): Promise<FieldResult[]> {
  const results: FieldResult[] = []

  // Ashby application form is at {jobUrl}/application
  const ashbyUrl = TEST_JOBS[1].url.replace(/\/$/, '') + '/application'
  await page.goto(ashbyUrl, { waitUntil: 'domcontentloaded', timeout: 30000 })

  // Ashby renders fields without a <form> element — wait for any text input or the Submit button
  try {
    await page.waitForSelector('input[type="text"], input[type="email"], button:has-text("Submit")', { timeout: 20000 })
  } catch {
    results.push({ status: 'skipped', label: 'form', reason: 'Ashby form did not load within 20s' })
    return results
  }

  await page.waitForTimeout(1500)

  // ── Text inputs ─────────────────────────────────────────────────────────────
  const allInputs = await page.locator('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="file"])').all()
  for (const input of allInputs) {
    const inputType = await input.getAttribute('type') ?? 'text'
    if (['checkbox', 'radio'].includes(inputType)) continue

    const labelText = await getLabelText(page, input)
    if (!labelText) continue

    const profileVal = matchFieldToProfile(labelText, profile)
    if (profileVal) {
      const ok = await tryFill(input, profileVal)
      results.push(ok
        ? { status: 'filled', label: labelText, value: profileVal, source: 'profile' }
        : { status: 'skipped', label: labelText, reason: 'Profile match but fill() threw' })
      continue
    }

    const abMatch = matchFieldToAnswerBank(labelText, answerBank)
    if (abMatch) {
      const ok = await tryFill(input, abMatch.value)
      results.push(ok
        ? { status: 'filled', label: labelText, value: abMatch.value, source: 'answer_bank' }
        : { status: 'skipped', label: labelText, reason: 'AB match but fill() threw' })
      continue
    }

    const required = await input.getAttribute('required')
    const ariaRequired = await input.getAttribute('aria-required')
    if (required !== null || ariaRequired === 'true') {
      results.push({ status: 'would-ask', label: labelText, reason: 'required — no profile/AB match' })
    } else {
      results.push({ status: 'skipped', label: labelText, reason: 'Unknown optional field' })
    }
  }

  // ── Textareas ───────────────────────────────────────────────────────────────
  const allTextareas = await page.locator('textarea').all()
  for (const ta of allTextareas) {
    const labelText = await getLabelText(page, ta)
    if (!labelText) continue

    const normLabel = labelText.toLowerCase()
    if (normLabel.includes('cover letter')) {
      results.push({ status: 'skipped', label: labelText, reason: 'Cover letter field — no draft available in test mode' })
      continue
    }

    const abMatch = matchFieldToAnswerBank(labelText, answerBank)
    if (abMatch) {
      const ok = await tryFill(ta, abMatch.value)
      results.push(ok
        ? { status: 'filled', label: labelText, value: abMatch.value, source: 'answer_bank' }
        : { status: 'skipped', label: labelText, reason: 'AB match but fill() threw' })
      continue
    }

    results.push({ status: 'would-ask', label: labelText, reason: 'Open-ended textarea — would generate+confirm or ask user' })
  }

  // ── File inputs ─────────────────────────────────────────────────────────────
  const allFileInputs = await page.locator('input[type="file"]').all()
  for (const fi of allFileInputs) {
    const labelText = await getLabelText(page, fi)
    const norm = labelText.toLowerCase()

    if (norm.includes('resume') || norm.includes('cv') || !labelText) {
      const ok = await tryUploadFile(fi, cvPath)
      results.push(ok
        ? { status: 'filled', label: labelText || 'Resume/CV', value: path.basename(cvPath), source: 'profile' }
        : { status: 'skipped', label: labelText || 'Resume/CV', reason: 'setInputFiles threw' })
      continue
    }

    results.push({ status: 'skipped', label: labelText || 'File input', reason: 'Unknown file field' })
  }

  // ── Selects ─────────────────────────────────────────────────────────────────
  const allSelects = await page.locator('select').all()
  for (const select of allSelects) {
    const labelText = await getLabelText(page, select)
    if (!labelText) continue

    const abMatch = matchFieldToAnswerBank(labelText, answerBank)
    if (abMatch) {
      try {
        await select.selectOption({ label: abMatch.value })
        results.push({ status: 'filled', label: labelText, value: abMatch.value, source: 'answer_bank' })
        continue
      } catch {
        results.push({ status: 'skipped', label: labelText, reason: 'AB match but selectOption threw' })
        continue
      }
    }

    const options = (await select.locator('option').allTextContents())
      .filter(o => o.trim() && !['--','select...','please select'].includes(o.trim().toLowerCase()))
    if (options.length > 0) {
      results.push({ status: 'would-ask', label: labelText, reason: `dropdown: ${options.slice(0,3).join(' / ')}…` })
    } else {
      results.push({ status: 'skipped', label: labelText, reason: 'No selectable options' })
    }
  }

  return results
}

// ── Greenhouse fill (any URL) ─────────────────────────────────────────────────
// Same logic as fillGreenhouse but takes an arbitrary URL parameter.

async function fillGreenhouseUrl(
  page: Page,
  url: string,
  profile: ProfileData,
  answerBank: Record<string, string>,
  cvPath: string,
): Promise<FieldResult[]> {
  const results: FieldResult[] = []

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })

  try {
    await page.waitForSelector('form, #application_form', { timeout: 15000 })
  } catch {
    results.push({ status: 'skipped', label: 'form', reason: 'Form did not load within 15s' })
    return results
  }

  // ── Known ID fields ───────────────────────────────────────────────────────
  const idFields: Array<[string, string, string]> = [
    ['#first_name',               profile.first_name,   'First Name'],
    ['#last_name',                profile.last_name,    'Last Name'],
    ['#email',                    profile.email,        'Email'],
    ['#phone',                    profile.phone,        'Phone'],
    ['#job_application_location', profile.location,     'Location'],
    ['#linkedin_profile',         profile.linkedin_url, 'LinkedIn'],
  ]
  for (const [selector, value, label] of idFields) {
    if (!value) { results.push({ status: 'skipped', label, reason: 'Profile value empty' }); continue }
    const el = page.locator(selector)
    if (await el.count() === 0) { results.push({ status: 'skipped', label, reason: 'Field not found on page' }); continue }
    const ok = await tryFill(el, value)
    results.push(ok
      ? { status: 'filled', label, value, source: 'profile' }
      : { status: 'skipped', label, reason: 'fill() threw' })
  }

  // ── Resume upload ─────────────────────────────────────────────────────────
  const fileInputs = await page.locator('input[type="file"]').all()
  let resumeUploaded = false
  for (const fi of fileInputs) {
    const lbl = (await getLabelText(page, fi)).toLowerCase()
    if (lbl.includes('resume') || lbl.includes('cv')) {
      const ok = await tryUploadFile(fi, cvPath)
      results.push(ok
        ? { status: 'filled', label: 'Resume/CV', value: path.basename(cvPath), source: 'profile' }
        : { status: 'skipped', label: 'Resume/CV', reason: 'setInputFiles threw' })
      resumeUploaded = ok
      break
    }
  }
  if (!resumeUploaded && fileInputs.length === 1) {
    const ok = await tryUploadFile(fileInputs[0], cvPath)
    results.push(ok
      ? { status: 'filled', label: 'Resume/CV', value: path.basename(cvPath), source: 'profile' }
      : { status: 'skipped', label: 'Resume/CV', reason: 'Only file input — setInputFiles threw' })
  } else if (!resumeUploaded) {
    results.push({ status: 'skipped', label: 'Resume/CV', reason: 'No matching file input found' })
  }

  // ── Custom questions (text/url inputs + textareas) ────────────────────────
  const handledIds = new Set(['first_name','last_name','email','phone','job_application_location','linkedin_profile'])
  const inputs = await page.locator('input[type="text"], input[type="url"], input[type="number"], textarea').all()

  for (const input of inputs) {
    const id = await input.getAttribute('id')
    if (id && handledIds.has(id)) continue
    const inputType = await input.getAttribute('type') ?? 'text'
    if (['file','hidden','submit','button'].includes(inputType)) continue

    const labelText = await getLabelText(page, input)
    if (!labelText) continue

    const profileVal = matchFieldToProfile(labelText, profile)
    if (profileVal) {
      const ok = await tryFill(input, profileVal)
      results.push(ok
        ? { status: 'filled', label: labelText, value: profileVal, source: 'profile' }
        : { status: 'skipped', label: labelText, reason: 'Profile match but fill() threw' })
      continue
    }

    const abMatch = matchFieldToAnswerBank(labelText, answerBank)
    if (abMatch) {
      const ok = await tryFill(input, abMatch.value)
      results.push(ok
        ? { status: 'filled', label: labelText, value: abMatch.value, source: 'answer_bank' }
        : { status: 'skipped', label: labelText, reason: 'AB match but fill() threw' })
      continue
    }

    const required = await input.getAttribute('required')
    const tagName = await input.evaluate((el: Element) => el.tagName.toLowerCase())
    const isTextarea = tagName === 'textarea'
    if (required !== null) {
      results.push({ status: 'would-ask', label: labelText, reason: isTextarea ? 'long-form required' : 'required short field' })
    } else {
      results.push({ status: 'skipped', label: labelText, reason: 'Unknown optional field' })
    }
  }

  // ── Dropdowns ─────────────────────────────────────────────────────────────
  const selects = await page.locator('select').all()
  for (const select of selects) {
    const labelText = await getLabelText(page, select)
    if (!labelText) continue
    const abMatch = matchFieldToAnswerBank(labelText, answerBank)
    if (abMatch) {
      try {
        await select.selectOption({ label: abMatch.value })
        results.push({ status: 'filled', label: labelText, value: abMatch.value, source: 'answer_bank' })
      } catch {
        results.push({ status: 'skipped', label: labelText, reason: 'AB match but selectOption threw' })
      }
      continue
    }
    const options = (await select.locator('option').allTextContents())
      .filter(o => o.trim() && !['--','select...','please select'].includes(o.trim().toLowerCase()))
    if (options.length > 0) {
      results.push({ status: 'would-ask', label: labelText, reason: `dropdown with ${options.length} options: ${options.slice(0,3).join(' / ')}…` })
    } else {
      results.push({ status: 'skipped', label: labelText, reason: 'No selectable options' })
    }
  }

  // ── Radio groups ──────────────────────────────────────────────────────────
  type RadioGroup2 = { name: string; labelText: string; options: string[] }
  let radioGroups2: RadioGroup2[] = []
  try {
    radioGroups2 = await page.evaluate(() => {
      const radios = document.querySelectorAll('input[type="radio"]')
      const groups: Record<string, RadioGroup2> = {}
      for (const radio of radios) {
        const name = (radio as HTMLInputElement).name
        if (!name) continue
        if (!groups[name]) {
          const fieldset = radio.closest('fieldset')
          const legend = fieldset?.querySelector('legend')?.textContent?.trim() ?? ''
          const parentDiv = radio.closest('.field, .form-field, .question-field, div[class*="field"]')
          const label = parentDiv?.querySelector('label:not([for]),.label,h4,h5')?.textContent?.trim() ?? legend
          groups[name] = { name, labelText: label, options: [] }
        }
        const val = (radio as HTMLInputElement).value
        if (val) groups[name].options.push(val)
      }
      return Object.values(groups)
    })
  } catch { /* ignore */ }

  for (const group of radioGroups2) {
    const { labelText, options } = group
    if (!labelText) continue
    const abMatch = matchFieldToAnswerBank(labelText, answerBank)
    if (abMatch) {
      const radio = page.locator(`input[type="radio"][name="${group.name}"][value="${abMatch.value}"]`)
      if (await radio.count() > 0) {
        try {
          await radio.first().check()
          results.push({ status: 'filled', label: labelText, value: abMatch.value, source: 'answer_bank' })
          continue
        } catch { /* ignore */ }
      }
    }
    results.push({ status: 'would-ask', label: labelText, reason: `radio group: ${options.slice(0,4).join(' / ')}` })
  }

  // ── Checkbox groups ───────────────────────────────────────────────────────
  type CbGroup = { name: string; labelText: string; options: string[] }
  let cbGroups: CbGroup[] = []
  try {
    cbGroups = await page.evaluate(() => {
      const cbs = document.querySelectorAll('input[type="checkbox"]')
      const groups: Record<string, { options: string[]; labelText: string; count: number }> = {}
      for (const cb of cbs) {
        const name = (cb as HTMLInputElement).name
        if (!name) continue
        if (!groups[name]) {
          const fieldset = cb.closest('fieldset')
          const legend = fieldset?.querySelector('legend')?.textContent?.trim() ?? ''
          const parentDiv = cb.closest('.field, .form-field, .question-field, div[class*="field"]')
          const label = parentDiv?.querySelector('label:not([for]),.label,h4,h5')?.textContent?.trim() ?? legend
          groups[name] = { options: [], labelText: label, count: 0 }
        }
        groups[name].count++
        const val = (cb as HTMLInputElement).value
        if (val) groups[name].options.push(val)
      }
      return Object.entries(groups).map(([name, g]) => ({ name, labelText: g.labelText, options: g.options }))
    })
  } catch { /* ignore */ }

  for (const group of cbGroups) {
    const { labelText, options } = group
    if (!labelText) continue
    results.push({ status: 'would-ask', label: labelText, reason: `checkboxes: ${options.slice(0,4).join(' / ')}` })
  }

  return results
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  if (!process.env.CRON_SECRET) {
    process.stderr.write('ERROR: CRON_SECRET not set\n')
    process.exit(1)
  }
  if (!process.env.APP_URL) {
    process.stderr.write('ERROR: APP_URL not set\n')
    process.exit(1)
  }

  log('test-fill: loading profile from API…')
  const queueRes = await apiFetch('/api/apply/queue')
  const { profile } = await queueRes.json() as { jobs: unknown[]; profile: ProfileData }
  log(`  profile: ${profile.first_name} ${profile.last_name} <${profile.email}>`)
  log(`  answer bank keys: ${Object.keys(profile.answer_bank).join(', ') || '(empty)'}`)

  // Ensure profile dir
  fs.mkdirSync(PROFILE_DIR, { recursive: true })

  // Download global CV
  log('\ntest-fill: downloading global CV…')
  let cvPath: string
  try {
    const cvBuf = await getCV('global')
    cvPath = path.join(PROFILE_DIR, 'cv_global.pdf')
    fs.writeFileSync(cvPath, cvBuf)
    log(`  saved to ${cvPath} (${cvBuf.length} bytes)`)
  } catch (err) {
    process.stderr.write(`ERROR: failed to download CV: ${err}\n`)
    process.exit(1)
  }

  log('\ntest-fill: launching browser (headed)…')
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    slowMo: 80,
    args: ['--no-sandbox'],
  })
  const page = await context.newPage()

  const dateStr = new Date().toISOString().slice(0, 10)

  try {
    // ── Test 1: Greenhouse / Canonical ───────────────────────────────────────
    log(`\n${'═'.repeat(60)}`)
    log(`TEST 1: ${TEST_JOBS[0].label}`)
    log(`URL: ${TEST_JOBS[0].url}`)
    log('═'.repeat(60))

    const ghResults = await fillGreenhouse(page, profile, profile.answer_bank, cvPath)
    printReport(TEST_JOBS[0].label, ghResults)

    // Screenshot → Desktop
    const ghScreenshot = path.join(DESKTOP, `greenhouse_canonical_${dateStr}.png`)
    await page.screenshot({ path: ghScreenshot, fullPage: true })
    log(`Screenshot saved: ${ghScreenshot}`)

    // ── Test 2: Ashby / PostHog ──────────────────────────────────────────────
    log(`\n${'═'.repeat(60)}`)
    log(`TEST 2: ${TEST_JOBS[1].label}`)
    log(`URL: ${TEST_JOBS[1].url}`)
    log('═'.repeat(60))

    const ashbyResults = await fillAshby(page, profile, profile.answer_bank, cvPath)
    printReport(TEST_JOBS[1].label, ashbyResults)

    // Screenshot → Desktop
    const ashbyScreenshot = path.join(DESKTOP, `ashby_triggerdev_${dateStr}.png`)
    await page.screenshot({ path: ashbyScreenshot, fullPage: true })
    log(`Screenshot saved: ${ashbyScreenshot}`)

    // ── Test 3: Greenhouse / Upsun (Platform.sh) ─────────────────────────────
    log(`\n${'═'.repeat(60)}`)
    log(`TEST 3: ${TEST_JOBS[2].label}`)
    log(`URL: ${TEST_JOBS[2].url}`)
    log('═'.repeat(60))

    // Reuse fillGreenhouse — override the hardcoded url inside by navigating page first
    const upsunPage = await context.newPage()
    await upsunPage.goto(TEST_JOBS[2].url, { waitUntil: 'domcontentloaded', timeout: 30000 })
    // fillGreenhouse navigates internally — create a wrapper that skips the navigation
    const upsunResults = await fillGreenhouseUrl(upsunPage, TEST_JOBS[2].url, profile, profile.answer_bank, cvPath)
    printReport(TEST_JOBS[2].label, upsunResults)

    const upsunScreenshot = path.join(DESKTOP, `greenhouse_upsun_${dateStr}.png`)
    await upsunPage.screenshot({ path: upsunScreenshot, fullPage: true })
    log(`Screenshot saved: ${upsunScreenshot}`)
    await upsunPage.close()

  } finally {
    log('\ntest-fill: closing browser…')
    await context.close()
  }

  log('\ntest-fill: done. Browser closed. Nothing was submitted.')
}

main().catch((err) => {
  process.stderr.write(`Fatal: ${err}\n`)
  process.exit(1)
})
