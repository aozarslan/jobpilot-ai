/**
 * Ashby ATS adapter.
 * Supports: jobs.ashbyhq.com/{company}/application
 */
import type { Page } from 'playwright'
import * as fs from 'fs'
import * as path from 'path'
import { BaseAdapter, FillResult, FilledField, SkippedField } from './base'
import type { QueueJob, ProfileData } from '../api-client'
import { PROFILE_DIR } from '../browser'
import {
  matchFieldToProfile,
  matchFieldToAnswerBank,
  findAnswerBankKey,
} from '../filler'
import { ask, askChoice, askConfirm } from '../ask'
import { generateCustomAnswer } from '../api-client'

export class AshbyAdapter extends BaseAdapter {
  name = 'Ashby'

  matches(url: string): boolean {
    return url.includes('jobs.ashbyhq.com')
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

    const baseUrl = (job.direct_apply_url ?? job.apply_url ?? '').replace(/\/$/, '')
    // Ashby job pages show a description; the form lives at {url}/application
    const applyUrl = baseUrl.includes('/application') ? baseUrl : `${baseUrl}/application`
    await page.goto(applyUrl, { waitUntil: 'domcontentloaded', timeout: 30000 })

    // Ashby renders fields without a <form> element — wait for any text input or the Submit button
    try {
      await page.waitForSelector('input[type="text"], input[type="email"], button:has-text("Submit")', { timeout: 20000 })
    } catch {
      skipped.push({ label: 'form', reason: 'Ashby form did not load within 20s' })
      return { filled, asked, skipped, answerBankUpdates }
    }

    // Brief extra wait for React hydration
    await page.waitForTimeout(1500)

    // ── Find all form fields ──────────────────────────────────────────────────
    const allInputs = await page.locator('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="file"])').all()
    const allTextareas = await page.locator('textarea').all()
    const allSelects = await page.locator('select').all()
    const allFileInputs = await page.locator('input[type="file"]').all()

    // Process text/url inputs
    for (const input of allInputs) {
      const inputType = await input.getAttribute('type') ?? 'text'
      if (['checkbox', 'radio'].includes(inputType)) continue

      const labelText = await this.getLabelText(page, input)
      if (!labelText) continue

      // Profile match
      const profileValue = matchFieldToProfile(labelText, profile)
      if (profileValue) {
        try {
          await input.fill(profileValue)
          filled.push({ label: labelText, value: profileValue, source: 'profile' })
          continue
        } catch { /* ignore */ }
      }

      // Answer bank match
      const abMatch = matchFieldToAnswerBank(labelText, answerBank)
      if (abMatch) {
        try {
          await input.fill(abMatch.value)
          filled.push({ label: labelText, value: abMatch.value, source: 'answer_bank' })
          continue
        } catch { /* ignore */ }
      }

      // Required unknown
      const required = await input.getAttribute('required')
      const ariaRequired = await input.getAttribute('aria-required')
      if (required !== null || ariaRequired === 'true') {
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

    // Process textareas
    for (const ta of allTextareas) {
      const labelText = await this.getLabelText(page, ta)
      if (!labelText) continue

      // Check if it's a cover letter field
      const normLabel = labelText.toLowerCase()
      if (normLabel.includes('cover letter') && coverLetter) {
        try {
          await ta.fill(coverLetter)
          filled.push({ label: labelText, value: coverLetter.slice(0, 80) + '...', source: 'profile' })
          continue
        } catch { /* ignore */ }
      }

      // Answer bank
      const abMatch = matchFieldToAnswerBank(labelText, answerBank)
      if (abMatch) {
        try {
          await ta.fill(abMatch.value)
          filled.push({ label: labelText, value: abMatch.value, source: 'answer_bank' })
          continue
        } catch { /* ignore */ }
      }

      // Generate answer for open-ended
      const generated = await generateCustomAnswer(labelText, job.title, job.company_name)
      if (generated) {
        process.stdout.write(`\n  Generated answer for "${labelText}":\n  ${generated.slice(0, 120)}...\n`)
        const accept = await askConfirm('  Accept this answer?')
        if (accept) {
          try {
            await ta.fill(generated)
            filled.push({ label: labelText, value: generated, source: 'generated' })
            continue
          } catch { /* ignore */ }
        }
      }

      process.stdout.write(`\n  Open-ended question: "${labelText}"\n`)
      const userVal = await ask('  Your answer (or press Enter to skip):')
      if (userVal) {
        try {
          await ta.fill(userVal)
          asked.push({ label: labelText, value: userVal, source: 'user_input' })
          answerBankUpdates[findAnswerBankKey(labelText) ?? this.slugify(labelText)] = userVal
        } catch { /* ignore */ }
      } else {
        skipped.push({ label: labelText, reason: 'User skipped' })
      }
    }

    // File inputs
    for (const input of allFileInputs) {
      const labelText = await this.getLabelText(page, input)
      const norm = labelText.toLowerCase()

      if (norm.includes('resume') || norm.includes('cv') || !labelText) {
        try {
          await input.setInputFiles(cvPath)
          filled.push({ label: labelText || 'Resume', value: path.basename(cvPath), source: 'profile' })
          continue
        } catch { /* ignore */ }
      }

      if (norm.includes('cover letter') && coverLetter) {
        const clPath = path.join(PROFILE_DIR, 'cover_letter.txt')
        fs.writeFileSync(clPath, coverLetter, 'utf8')
        try {
          await input.setInputFiles(clPath)
          filled.push({ label: labelText, value: 'cover_letter.txt', source: 'profile' })
          continue
        } catch { /* ignore */ }
      }

      skipped.push({ label: labelText || 'File input', reason: 'Unknown file field' })
    }

    // Selects
    for (const select of allSelects) {
      const labelText = await this.getLabelText(page, select)
      if (!labelText) continue

      const abMatch = matchFieldToAnswerBank(labelText, answerBank)
      if (abMatch) {
        try {
          await select.selectOption({ label: abMatch.value })
          filled.push({ label: labelText, value: abMatch.value, source: 'answer_bank' })
          continue
        } catch {
          try {
            await select.selectOption({ value: abMatch.value })
            filled.push({ label: labelText, value: abMatch.value, source: 'answer_bank' })
            continue
          } catch { /* ignore */ }
        }
      }

      const options = await select.locator('option').allTextContents()
      const filteredOptions = options.filter(o => o.trim() && !['--', 'select...', 'please select'].includes(o.trim().toLowerCase()))
      if (filteredOptions.length > 0) {
        process.stdout.write(`\n  Dropdown: "${labelText}"\n`)
        const chosen = await askChoice('  Select an option:', filteredOptions)
        if (chosen) {
          try {
            await select.selectOption({ label: chosen })
            asked.push({ label: labelText, value: chosen, source: 'user_input' })
            answerBankUpdates[findAnswerBankKey(labelText) ?? this.slugify(labelText)] = chosen
          } catch { /* ignore */ }
        }
      } else {
        skipped.push({ label: labelText, reason: 'No selectable options' })
      }
    }

    return { filled, asked, skipped, answerBankUpdates }
  }

  private async getLabelText(
    page: Page,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    locator: any
  ): Promise<string> {
    try {
      const ariaLabel = await locator.getAttribute('aria-label')
      if (ariaLabel) return ariaLabel

      const id = await locator.getAttribute('id')
      if (id) {
        const label = page.locator(`label[for="${id}"]`)
        if (await label.count() > 0) return await label.first().innerText()
      }

      // Walk up the DOM looking for a label-like element (covers Ashby's <p> labels too)
      const parentLabel = await locator.evaluate((el: Element) => {
        const parent = el.closest('[class*="field"], [class*="question"], [class*="form-item"], div')
        if (!parent) return ''
        const label = parent.querySelector('label, [class*="label"]')
        if (label?.textContent?.trim()) return label.textContent.trim()
        // Ashby uses <p> or <strong> above inputs
        const p = parent.querySelector('p, strong, b, h3, h4, h5')
        if (p?.textContent?.trim()) return p.textContent.trim()
        return ''
      })
      if (parentLabel) return parentLabel

      // Fall back to placeholder only if nothing else found
      const placeholder = await locator.getAttribute('placeholder')
      if (placeholder) return placeholder
    } catch {
      // ignore
    }
    return ''
  }

  private slugify(text: string): string {
    return text.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 50)
  }
}
