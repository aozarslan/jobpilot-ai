/**
 * Lever ATS adapter.
 * Supports: jobs.lever.co/{company}/{uuid} and jobs.lever.co/{company}/{uuid}/apply
 *
 * Lever's apply form uses named inputs with predictable name attributes:
 *   name, email, phone, org, urls[LinkedIn], urls[GitHub], urls[Portfolio]
 * Custom questions live in .application-question divs, each with a label + input/select/textarea.
 */
import type { Page } from 'playwright'
import * as path from 'path'
import { BaseAdapter, FillResult, FilledField, SkippedField } from './base'
import type { QueueJob, ProfileData } from '../api-client'
import {
  matchFieldToProfile,
  matchFieldToAnswerBank,
  findAnswerBankKey,
} from '../filler'
import { ask, askWithTurkish, askChoiceWithTurkish } from '../ask'
import { generateCustomAnswer, translateQuestion, translateAnswer, translateOptions } from '../api-client'

export class LeverAdapter extends BaseAdapter {
  name = 'Lever'

  matches(url: string): boolean {
    return url.includes('jobs.lever.co')
  }

  async fill(
    page: Page,
    job: QueueJob,
    profile: ProfileData,
    answerBank: Record<string, string>,
    cvPath: string,
    coverLetter: string | null
  ): Promise<FillResult> {
    const filled: FilledField[] = []
    const asked: FilledField[] = []
    const skipped: SkippedField[] = []
    const answerBankUpdates: Record<string, string> = {}

    // Lever apply form URL: ensure /apply suffix
    const base = (job.direct_apply_url ?? job.apply_url ?? '').replace(/\/apply\/?$/, '')
    const applyUrl = `${base}/apply`
    await page.goto(applyUrl, { waitUntil: 'domcontentloaded', timeout: 30000 })

    // Wait for the application form to appear
    try {
      await page.waitForSelector('.application-form, form[class*="application"], input[name="name"]', { timeout: 20000 })
    } catch {
      skipped.push({ label: 'form', reason: 'Lever form did not load within 20s' })
      return { filled, asked, skipped, answerBankUpdates }
    }
    await page.waitForTimeout(800)

    // AI policy scan
    const { scanForAIPolicy } = await import('../policy')
    const policyScan = await scanForAIPolicy(page)
    const aiPolicyMode = policyScan.found
    if (aiPolicyMode) {
      process.stdout.write('\n\x1b[41m\x1b[37m  ⛔ AI POLICY DETECTED \x1b[0m\n')
      for (const line of policyScan.policyText.split('\n')) {
        process.stdout.write(`\x1b[31m    ${line}\x1b[0m\n`)
      }
      process.stdout.write('\x1b[31m  MANUAL WRITING MODE: factual fields will be filled, open-ended answers left blank.\x1b[0m\n\n')
    }

    // ── Standard Lever fields (named inputs) ─────────────────────────────────

    // Full name (Lever uses one combined name field, not split)
    await this.fillByName(page, 'name', `${profile.first_name} ${profile.last_name}`.trim(), 'Full Name', filled, asked, skipped)
    await this.fillByName(page, 'email',  profile.email,        'Email',  filled, asked, skipped)
    await this.fillByName(page, 'phone',  profile.phone,        'Phone',  filled, asked, skipped)
    await this.fillByName(page, 'org',    '',                   'Current Organization', filled, asked, skipped, true /* optional */)

    // Social links
    await this.fillByName(page, 'urls[LinkedIn]', profile.linkedin_url, 'LinkedIn URL', filled, asked, skipped)
    await this.fillByName(page, 'urls[GitHub]',   profile.github_url,   'GitHub URL',   filled, asked, skipped)

    // ── Resume upload ──────────────────────────────────────────────────────────
    const resumeInput = page.locator('input[type="file"]').first()
    if (await resumeInput.count() > 0) {
      try {
        await resumeInput.setInputFiles(cvPath)
        filled.push({ label: 'Resume/CV', value: path.basename(cvPath), source: 'profile' })
      } catch {
        skipped.push({ label: 'Resume/CV', reason: 'File upload failed' })
      }
    } else {
      skipped.push({ label: 'Resume/CV', reason: 'No file input found' })
    }

    // ── Cover letter / comments textarea ──────────────────────────────────────
    const commentsTextarea = page.locator(
      'textarea[name="comments"], textarea[placeholder*="letter"], textarea[placeholder*="comment"]'
    ).first()
    if (await commentsTextarea.count() > 0 && coverLetter) {
      if (!aiPolicyMode) {
        try {
          await commentsTextarea.fill(coverLetter)
          filled.push({ label: 'Additional Information', value: coverLetter.slice(0, 80) + '...', source: 'profile' })
        } catch {
          skipped.push({ label: 'Additional Information', reason: 'Could not fill textarea' })
        }
      } else {
        skipped.push({ label: 'Additional Information', reason: 'ai_policy_manual' })
      }
    }

    // ── Custom questions ───────────────────────────────────────────────────────
    const residencyFail = await this.fillCustomQuestions(
      page, job, profile, answerBank, answerBankUpdates, filled, asked, skipped, aiPolicyMode
    )
    if (residencyFail) {
      return {
        filled, asked, skipped, answerBankUpdates,
        aiPolicyDetected: policyScan.found ? policyScan.policyText : undefined,
        residencyCheckFailed: residencyFail,
      }
    }

    return { filled, asked, skipped, answerBankUpdates, aiPolicyDetected: policyScan.found ? policyScan.policyText : undefined }
  }

  // ── Helpers ──────────────────────────────────────────────────────────────────

  private async fillByName(
    page: Page,
    nameAttr: string,
    value: string,
    label: string,
    filled: FilledField[],
    asked: FilledField[],
    skipped: SkippedField[],
    optional = false
  ): Promise<void> {
    const el = page.locator(`input[name="${nameAttr}"], textarea[name="${nameAttr}"]`)
    if (await el.count() === 0) return

    if (value) {
      try {
        await el.first().fill(value)
        filled.push({ label, value, source: 'profile' })
        return
      } catch { /* fall through */ }
    }

    if (optional) {
      skipped.push({ label, reason: 'Optional field, no value available' })
      return
    }

    process.stdout.write(`\n  Required field: "${label}"\n`)
    const userVal = await ask('  Your answer (or press Enter to skip):')
    if (userVal) {
      try {
        await el.first().fill(userVal)
        asked.push({ label, value: userVal, source: 'user_input' })
      } catch {
        skipped.push({ label, reason: 'fill() threw after user input' })
      }
    } else {
      skipped.push({ label, reason: 'User skipped' })
    }
  }

  private async getLabelText(page: Page, locator: import('playwright').Locator): Promise<string> {
    try {
      const ariaLabel = await locator.getAttribute('aria-label')
      if (ariaLabel) return ariaLabel

      const id = await locator.getAttribute('id')
      if (id) {
        const lbl = page.locator(`label[for="${id}"]`)
        if (await lbl.count() > 0) return (await lbl.first().innerText()).trim()
      }

      const parentLabel = await locator.evaluate((el: Element) => {
        const parent = el.closest('.application-question, .application-field, fieldset, div')
        if (!parent) return ''
        const lbl = parent.querySelector('label, legend, .question-header, h4, h5, p > strong')
        return lbl?.textContent?.trim() ?? ''
      })
      if (parentLabel) return parentLabel

      const placeholder = await locator.getAttribute('placeholder')
      if (placeholder) return placeholder
    } catch { /* ignore */ }
    return ''
  }

  private slugify(text: string): string {
    return text.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 50)
  }

  private async fillCustomQuestions(
    page: Page,
    job: QueueJob,
    profile: ProfileData,
    answerBank: Record<string, string>,
    answerBankUpdates: Record<string, string>,
    filled: FilledField[],
    asked: FilledField[],
    skipped: SkippedField[],
    aiPolicyMode: boolean
  ): Promise<{ question: string; options: string[] } | null> {
    // Lever custom questions are in .application-question sections
    // Skip the standard fields already handled above
    const HANDLED_NAMES = new Set(['name', 'email', 'phone', 'org',
      'urls[LinkedIn]', 'urls[GitHub]', 'urls[Portfolio]', 'urls[Twitter]', 'comments'])

    const inputs = await page.locator(
      'input[type="text"], input[type="url"], input[type="number"], input[type="email"], textarea'
    ).all()
    const selects = await page.locator('select').all()
    const radioGroups = await this.getLeverRadioGroups(page)

    // Text inputs / textareas in custom question sections
    for (const input of inputs) {
      const nameAttr = await input.getAttribute('name') ?? ''
      if (HANDLED_NAMES.has(nameAttr)) continue
      const inputType = await input.getAttribute('type') ?? 'text'
      if (['file', 'hidden', 'submit', 'button'].includes(inputType)) continue

      const labelText = await this.getLabelText(page, input)
      if (!labelText) continue

      const tagName = await input.evaluate((el: Element) => el.tagName.toLowerCase())
      const isTextarea = tagName === 'textarea'

      const profileValue = matchFieldToProfile(labelText, profile)
      if (profileValue) {
        try {
          await input.fill(profileValue)
          filled.push({ label: labelText, value: profileValue, source: 'profile' })
          continue
        } catch { /* ignore */ }
      }

      const abMatch = matchFieldToAnswerBank(labelText, answerBank)

      if (isTextarea) {
        if (aiPolicyMode) {
          const trQ = await translateQuestion(labelText).catch(() => labelText)
          process.stdout.write(`\n  [${labelText}] — yazman gerekiyor (AI policy)\n  TR: ${trQ}\n`)
          skipped.push({ label: labelText, reason: 'ai_policy_manual' })
          continue
        }
        const trQ = await translateQuestion(labelText).catch(() => labelText)
        const translateFn = (tr: string) => translateAnswer(tr, labelText, job.title, job.company_name)
        const generateFn  = () => generateCustomAnswer(labelText, job.title, job.company_name)
        const answer = await askWithTurkish(labelText, trQ, translateFn, generateFn, abMatch?.value)
        if (answer !== null) {
          try {
            await input.fill(answer)
            filled.push({ label: labelText, value: answer, source: 'user_input' })
            answerBankUpdates[findAnswerBankKey(labelText) ?? this.slugify(labelText)] = answer
          } catch { /* ignore */ }
        } else {
          skipped.push({ label: labelText, reason: 'User skipped' })
        }
        continue
      }

      if (abMatch) {
        try {
          await input.fill(abMatch.value)
          filled.push({ label: labelText, value: abMatch.value, source: 'answer_bank' })
          continue
        } catch { /* ignore */ }
      }

      const required = await input.getAttribute('required')
      if (required !== null) {
        process.stdout.write(`\n  Required field: "${labelText}"\n`)
        const userVal = await ask('  Your answer (or press Enter to skip):')
        if (userVal) {
          try {
            await input.fill(userVal)
            asked.push({ label: labelText, value: userVal, source: 'user_input' })
            answerBankUpdates[findAnswerBankKey(labelText) ?? this.slugify(labelText)] = userVal
          } catch { /* ignore */ }
        } else {
          skipped.push({ label: labelText, reason: 'User skipped required field' })
        }
      } else {
        skipped.push({ label: labelText, reason: 'Unknown optional field' })
      }
    }

    // Dropdowns
    for (const select of selects) {
      const labelText = await this.getLabelText(page, select)
      if (!labelText) continue

      const abMatch = matchFieldToAnswerBank(labelText, answerBank, 'select')
      if (abMatch) {
        const ok = await select.selectOption({ label: abMatch.value }).then(() => true).catch(async () => {
          return select.selectOption({ value: abMatch.value }).then(() => true).catch(() => false)
        })
        if (ok) { filled.push({ label: labelText, value: abMatch.value, source: 'answer_bank' }); continue }
      }

      const options = (await select.locator('option').allTextContents())
        .filter(o => o.trim() && !['--', 'select...', 'please select'].includes(o.trim().toLowerCase()))
      if (options.length === 0) { skipped.push({ label: labelText, reason: 'No options' }); continue }

      process.stdout.write(`\n  Dropdown: "${labelText}"\n`)
      const { question: trQ, options: trOpts } = await translateOptions(labelText, options).catch(() => ({ question: labelText, options }))
      const chosen = await askChoiceWithTurkish('  Select an option (or press Enter to skip):', options, trQ, trOpts)
      if (chosen) {
        await select.selectOption({ label: chosen }).catch(() => {})
        asked.push({ label: labelText, value: chosen, source: 'user_input' })
        answerBankUpdates[findAnswerBankKey(labelText) ?? this.slugify(labelText)] = chosen
      }
    }

    // Radio groups
    for (const group of radioGroups) {
      const { name, labelText, options } = group
      const abMatch = matchFieldToAnswerBank(labelText, answerBank, 'radio')
      if (abMatch) {
        const radio = page.locator(`input[type="radio"][name="${name}"][value="${abMatch.value}"]`)
        if (await radio.count() > 0) {
          await radio.first().check().catch(() => {})
          filled.push({ label: labelText, value: abMatch.value, source: 'answer_bank' })
          continue
        }
      }

      process.stdout.write(`\n  Radio: "${labelText}"\n`)
      const { question: trQ, options: trOpts } = await translateOptions(labelText, options).catch(() => ({ question: labelText, options }))
      const chosen = await askChoiceWithTurkish('  Select an option:', options, trQ, trOpts)
      if (chosen) {
        const radio = page.locator(`input[type="radio"][name="${name}"][value="${chosen}"]`)
        if (await radio.count() > 0) await radio.first().check().catch(() => {})
        else await page.locator(`input[type="radio"][name="${name}"]`).filter({ hasText: chosen }).first().check().catch(() => {})
        asked.push({ label: labelText, value: chosen, source: 'user_input' })
        answerBankUpdates[findAnswerBankKey(labelText) ?? this.slugify(labelText)] = chosen
      } else {
        skipped.push({ label: labelText, reason: 'User skipped radio group' })
      }
    }

    // Residency check
    const residencyResult = await this.checkResidencyEligibility(page)
    if (residencyResult) return residencyResult

    return null
  }

  private async getLeverRadioGroups(
    page: Page
  ): Promise<Array<{ name: string; labelText: string; options: string[] }>> {
    try {
      return await page.evaluate(() => {
        const radios = document.querySelectorAll('input[type="radio"]')
        const groups: Record<string, { options: string[]; labelText: string }> = {}
        for (const r of radios) {
          const name = (r as HTMLInputElement).name
          if (!name) continue
          if (!groups[name]) {
            const q = r.closest('.application-question, fieldset, div[class*="question"]')
            const lbl = q?.querySelector('label:not([for]), legend, .question-header, h4, strong')?.textContent?.trim() ?? ''
            groups[name] = { options: [], labelText: lbl }
          }
          const val = (r as HTMLInputElement).value
          if (val) groups[name].options.push(val)
        }
        return Object.entries(groups).map(([name, g]) => ({ name, ...g }))
      })
    } catch { return [] }
  }

  private async checkResidencyEligibility(
    page: Page
  ): Promise<{ question: string; options: string[] } | null> {
    const RESIDENCY_PATTERNS = ['reside', 'residence', 'residing', 'hiring location', 'eligible location', 'work location']
    const TURKEY_TERMS = ['turkey', 'türkiye', 'istanbul', 'tr']

    const selects = await page.locator('select').all()
    for (const select of selects) {
      const labelText = (await this.getLabelText(page, select)).toLowerCase()
      if (!RESIDENCY_PATTERNS.some(p => labelText.includes(p))) continue
      const opts = (await select.locator('option').allTextContents()).map(o => o.trim()).filter(Boolean)
      if (opts.length < 2) continue
      const hasTurkey = opts.some(o => TURKEY_TERMS.some(t => o.toLowerCase().includes(t)))
      if (!hasTurkey) return { question: await this.getLabelText(page, select), options: opts }
    }
    return null
  }
}
