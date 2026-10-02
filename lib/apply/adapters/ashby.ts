/**
 * Ashby ATS adapter.
 * Supports: jobs.ashbyhq.com/{company}/{id} — navigates to {url}/application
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
import { ask, askChoice, askGeneratedAnswer, askWithTurkish, askChoiceWithTurkish } from '../ask'
import { generateCustomAnswer, translateQuestion, translateAnswer, translateOptions } from '../api-client'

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

    // Ashby job pages show a description; the form lives at {url}/application
    const baseUrl = (job.direct_apply_url ?? job.apply_url ?? '').replace(/\/$/, '')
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

    // AI policy scan
    const { scanForAIPolicy } = await import('../policy')
    const policyScan = await scanForAIPolicy(page)
    const aiPolicyMode = policyScan.found
    if (aiPolicyMode) {
      process.stdout.write('\n\x1b[41m\x1b[37m  ⛔ AI POLICY DETECTED \x1b[0m\n')
      process.stdout.write('\x1b[31m  Policy text:\x1b[0m\n')
      for (const line of policyScan.policyText.split('\n')) {
        process.stdout.write(`\x1b[31m    ${line}\x1b[0m\n`)
      }
      process.stdout.write('\x1b[31m  MANUAL WRITING MODE: factual fields will be filled, open-ended answers left blank.\x1b[0m\n\n')
    }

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

      // Check if this is a combobox (country/location autocomplete)
      const role = await input.getAttribute('role')
      const ariaAutocomplete = await input.getAttribute('aria-autocomplete')
      const placeholder = await input.getAttribute('placeholder') ?? ''
      const isCombobox = role === 'combobox' || ariaAutocomplete !== null || placeholder.toLowerCase().includes('start typing')

      if (isCombobox) {
        // Try answer bank first
        const abMatch = matchFieldToAnswerBank(labelText, answerBank)
        if (abMatch) {
          const selected = await this.fillCombobox(page, input, [abMatch.value], labelText, filled, 'answer_bank')
          if (selected) continue
        }

        // Try profile location as country candidate
        const profileVal = matchFieldToProfile(labelText, profile)
        const candidates = profileVal
          ? [profileVal, 'Turkey', 'Türkiye']
          : ['Turkey', 'Türkiye']
        const selected = await this.fillCombobox(page, input, candidates, labelText, filled, profileVal ? 'profile' : 'answer_bank')
        if (selected) {
          answerBankUpdates[findAnswerBankKey(labelText) ?? 'country'] = selected
          continue
        }

        // Combobox but no confident match — show full option list and ask
        const comboOptions = await this.getComboboxOptions(page, input)
        if (comboOptions.length > 0) {
          process.stdout.write(`\n  Combobox: "${labelText}" — no match found\n`)
          const chosen = await askChoice('  Select an option (or press Enter to skip):', comboOptions)
          if (chosen) {
            const sel = await this.fillCombobox(page, input, [chosen], labelText, asked as FilledField[], 'user_input')
            const val = sel ?? chosen
            if (!sel) {
              await input.fill(chosen).catch(() => {})
              asked.push({ label: labelText, value: chosen, source: 'user_input' })
            }
            answerBankUpdates[findAnswerBankKey(labelText) ?? this.slugify(labelText)] = val
          } else {
            skipped.push({ label: labelText, reason: 'User skipped combobox' })
          }
        } else {
          process.stdout.write(`\n  Required combobox: "${labelText}"\n`)
          const userVal = await ask('  Type a value to search, or press Enter to skip:')
          if (userVal) {
            const selected2 = await this.fillCombobox(page, input, [userVal], labelText, asked as FilledField[], 'user_input')
            if (selected2) {
              answerBankUpdates[findAnswerBankKey(labelText) ?? this.slugify(labelText)] = selected2
            } else {
              await input.fill(userVal).catch(() => {})
              asked.push({ label: labelText, value: userVal, source: 'user_input' })
              answerBankUpdates[findAnswerBankKey(labelText) ?? this.slugify(labelText)] = userVal
            }
          } else {
            skipped.push({ label: labelText, reason: 'User skipped combobox' })
          }
        }
        continue
      }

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

      // Required unknown — always ask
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

    // Process textareas (any length → generate → accept/edit/skip → ask)
    for (const ta of allTextareas) {
      const labelText = await this.getLabelText(page, ta)
      if (!labelText) continue

      // Cover letter field
      const normLabel = labelText.toLowerCase()
      if (normLabel.includes('cover letter') && coverLetter) {
        try {
          await ta.fill(coverLetter)
          filled.push({ label: labelText, value: coverLetter.slice(0, 80) + '...', source: 'profile' })
          continue
        } catch { /* ignore */ }
      }

      // Answer bank — don't auto-fill; pass to Turkish flow for confirmation
      const abMatch = matchFieldToAnswerBank(labelText, answerBank)

      if (aiPolicyMode) {
        // AI policy: skip generation/translation, show label, leave field empty
        const trQ = await translateQuestion(labelText).catch(() => labelText)
        process.stdout.write(`\n  [${labelText}] — yazman gerekiyor (AI policy)\n`)
        process.stdout.write(`  TR: ${trQ}\n`)
        skipped.push({ label: labelText, reason: 'ai_policy_manual' })
        continue
      }

      // Normal mode: ask with Turkish flow
      const trQ = await translateQuestion(labelText).catch(() => labelText)
      const translateFn = (tr: string) => translateAnswer(tr, labelText, job.title, job.company_name)
      const generateFn = () => generateCustomAnswer(labelText, job.title, job.company_name)
      const answer = await askWithTurkish(labelText, trQ, translateFn, generateFn, abMatch?.value)
      if (answer !== null) {
        try {
          await ta.fill(answer)
          filled.push({ label: labelText, value: answer, source: 'user_input' })
          answerBankUpdates[findAnswerBankKey(labelText) ?? this.slugify(labelText)] = answer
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
        const { question: trQ2, options: trOpts2 } = await translateOptions(labelText, filteredOptions).catch(() => ({ question: labelText, options: filteredOptions }))
        const chosen = await askChoiceWithTurkish('  Select an option:', filteredOptions, trQ2, trOpts2)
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

    return { filled, asked, skipped, answerBankUpdates, aiPolicyDetected: policyScan.found ? policyScan.policyText : undefined }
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

      // Walk up the DOM — covers Ashby's <p> labels above inputs
      const parentLabel = await locator.evaluate((el: Element) => {
        const parent = el.closest('[class*="field"], [class*="question"], [class*="form-item"], div')
        if (!parent) return ''
        const label = parent.querySelector('label, [class*="label"]')
        if (label?.textContent?.trim()) return label.textContent.trim()
        // Ashby uses <p> or <strong> as label text
        const p = parent.querySelector('p, strong, b, h3, h4, h5')
        if (p?.textContent?.trim()) return p.textContent.trim()
        return ''
      })
      if (parentLabel) return parentLabel

      // Placeholder as last resort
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
