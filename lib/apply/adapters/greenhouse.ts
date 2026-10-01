/**
 * Greenhouse ATS adapter.
 * Supports: boards.greenhouse.io/{company}/jobs/{id} and job-boards.greenhouse.io/{company}/jobs/{id}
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

export class GreenhouseAdapter extends BaseAdapter {
  name = 'Greenhouse'

  matches(url: string): boolean {
    return url.includes('boards.greenhouse.io') || url.includes('job-boards.greenhouse.io')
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

    const applyUrl = job.direct_apply_url ?? job.apply_url ?? ''

    // Canary warning already handled by orchestrator — just navigate
    await page.goto(applyUrl, { waitUntil: 'domcontentloaded', timeout: 30000 })

    // Wait for form to appear
    try {
      await page.waitForSelector('form, #application_form', { timeout: 15000 })
    } catch {
      skipped.push({ label: 'form', reason: 'Form did not load within 15s' })
      return { filled, asked, skipped, answerBankUpdates }
    }

    // ── Fill known fields by ID ───────────────────────────────────────────────

    // First name
    await this.fillById(page, '#first_name', profile.first_name, 'First Name', filled)
    // Last name
    await this.fillById(page, '#last_name', profile.last_name, 'Last Name', filled)
    // Email
    await this.fillById(page, '#email', profile.email, 'Email', filled)
    // Phone
    await this.fillById(page, '#phone', profile.phone, 'Phone', filled)
    // Location
    await this.fillById(page, '#job_application_location', profile.location, 'Location', filled)
    // LinkedIn
    await this.fillById(page, '#linkedin_profile', profile.linkedin_url, 'LinkedIn', filled)

    // ── Resume upload ─────────────────────────────────────────────────────────
    const resumeUploaded = await this.uploadFile(
      page,
      cvPath,
      ['resume', 'cv'],
      'Resume/CV',
      filled
    )
    if (!resumeUploaded) {
      skipped.push({ label: 'Resume', reason: 'Could not find resume upload field' })
    }

    // ── Cover letter ──────────────────────────────────────────────────────────
    if (coverLetter) {
      // Try textarea first
      const clTextarea = await this.findTextareaByLabel(page, ['cover letter'])
      if (clTextarea) {
        try {
          await clTextarea.fill(coverLetter)
          filled.push({ label: 'Cover Letter', value: coverLetter.slice(0, 80) + '...', source: 'profile' })
        } catch {
          skipped.push({ label: 'Cover Letter', reason: 'Could not fill cover letter textarea' })
        }
      } else {
        // Try file upload
        const clPath = path.join(PROFILE_DIR, 'cover_letter.txt')
        fs.writeFileSync(clPath, coverLetter, 'utf8')
        const clUploaded = await this.uploadFile(page, clPath, ['cover letter'], 'Cover Letter', filled)
        if (!clUploaded) {
          skipped.push({ label: 'Cover Letter', reason: 'No cover letter field found' })
        }
      }
    }

    // ── Custom questions ──────────────────────────────────────────────────────
    await this.fillCustomQuestions(
      page, job, profile, answerBank, answerBankUpdates, filled, asked, skipped
    )

    return { filled, asked, skipped, answerBankUpdates }
  }

  // ── Helpers ─────────────────────────────────────────────────────────────────

  private async fillById(
    page: Page,
    selector: string,
    value: string,
    label: string,
    filled: FilledField[]
  ): Promise<boolean> {
    if (!value) return false
    try {
      const el = page.locator(selector)
      const count = await el.count()
      if (count === 0) return false
      await el.fill(value)
      filled.push({ label, value, source: 'profile' })
      return true
    } catch {
      return false
    }
  }

  private async uploadFile(
    page: Page,
    filePath: string,
    labelHints: string[],
    fieldLabel: string,
    filled: FilledField[]
  ): Promise<boolean> {
    // Try to find a file input near a label containing any of the hints
    const fileInputs = await page.locator('input[type="file"]').all()
    for (const input of fileInputs) {
      // Get surrounding text to check label
      const labelText = await this.getLabelText(page, input)
      const norm = labelText.toLowerCase()
      const matches = labelHints.some(hint => norm.includes(hint))
      let nearbyMatch = false
      if (!matches) {
        for (const hint of labelHints) {
          if (await this.nearbyTextContains(page, input, hint)) { nearbyMatch = true; break }
        }
      }
      if (matches || nearbyMatch) {
        try {
          await input.setInputFiles(filePath)
          filled.push({ label: fieldLabel, value: path.basename(filePath), source: 'profile' })
          return true
        } catch {
          continue
        }
      }
    }
    // If only one file input, try it for resume
    if (fileInputs.length === 1 && labelHints.includes('resume')) {
      try {
        await fileInputs[0].setInputFiles(filePath)
        filled.push({ label: fieldLabel, value: path.basename(filePath), source: 'profile' })
        return true
      } catch {
        return false
      }
    }
    return false
  }

  private async findTextareaByLabel(
    page: Page,
    hints: string[]
  ): Promise<import('playwright').Locator | null> {
    const textareas = await page.locator('textarea').all()
    for (const ta of textareas) {
      const labelText = await this.getLabelText(page, ta)
      const norm = labelText.toLowerCase()
      if (hints.some(h => norm.includes(h))) return ta
    }
    return null
  }

  private async getLabelText(
    page: Page,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    locator: any
  ): Promise<string> {
    try {
      // Check aria-label
      const ariaLabel = await locator.getAttribute('aria-label')
      if (ariaLabel) return ariaLabel

      // Check placeholder
      const placeholder = await locator.getAttribute('placeholder')
      if (placeholder) return placeholder

      // Check id → find label[for=id]
      const id = await locator.getAttribute('id')
      if (id) {
        const label = page.locator(`label[for="${id}"]`)
        const count = await label.count()
        if (count > 0) return await label.first().innerText()
      }

      // Check parent div for label
      const parentLabel = await locator.evaluate((el: Element) => {
        const parent = el.closest('.field, .form-field, .application-field, div')
        if (!parent) return ''
        const label = parent.querySelector('label')
        return label?.textContent?.trim() ?? ''
      })
      if (parentLabel) return parentLabel
    } catch {
      // ignore
    }
    return ''
  }

  private async nearbyTextContains(
    page: Page,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    locator: any,
    hint: string
  ): Promise<boolean> {
    try {
      const text = await locator.evaluate((el: Element) => {
        const parent = el.parentElement?.parentElement
        return parent?.textContent?.toLowerCase() ?? ''
      })
      return text.includes(hint.toLowerCase())
    } catch {
      return false
    }
  }

  private async fillCustomQuestions(
    page: Page,
    job: QueueJob,
    profile: ProfileData,
    answerBank: Record<string, string>,
    answerBankUpdates: Record<string, string>,
    filled: FilledField[],
    asked: FilledField[],
    skipped: SkippedField[]
  ): Promise<void> {
    // Get all inputs and textareas not already handled
    const handledSelectors = ['#first_name', '#last_name', '#email', '#phone', '#job_application_location', '#linkedin_profile']
    const inputs = await page.locator('input[type="text"], input[type="url"], input[type="number"], textarea').all()
    const selects = await page.locator('select').all()
    const radioGroups = await this.getRadioGroups(page)

    // Text/URL inputs
    for (const input of inputs) {
      const id = await input.getAttribute('id')
      if (id && handledSelectors.includes(`#${id}`)) continue
      const inputType = await input.getAttribute('type') ?? 'text'
      if (['file', 'hidden', 'submit', 'button'].includes(inputType)) continue

      const labelText = await this.getLabelText(page, input)
      if (!labelText) continue

      const tagName = await input.evaluate((el: Element) => el.tagName.toLowerCase())
      const isTextarea = tagName === 'textarea'

      // Try profile match
      const profileValue = matchFieldToProfile(labelText, profile)
      if (profileValue) {
        try {
          await input.fill(profileValue)
          filled.push({ label: labelText, value: profileValue, source: 'profile' })
          continue
        } catch { /* ignore */ }
      }

      // Try answer bank match
      const abMatch = matchFieldToAnswerBank(labelText, answerBank)
      if (abMatch) {
        try {
          await input.fill(abMatch.value)
          filled.push({ label: labelText, value: abMatch.value, source: 'answer_bank' })
          continue
        } catch { /* ignore */ }
      }

      // Long textarea → generate or ask
      if (isTextarea) {
        const generated = await generateCustomAnswer(labelText, job.title, job.company_name)
        if (generated) {
          process.stdout.write(`\n  Generated answer for "${labelText}":\n  ${generated.slice(0, 120)}...\n`)
          const accept = await askConfirm('  Accept this answer?')
          if (accept) {
            try {
              await input.fill(generated)
              filled.push({ label: labelText, value: generated, source: 'generated' })
              continue
            } catch { /* ignore */ }
          }
        }
        // Ask user to type
        process.stdout.write(`\n  Open-ended question: "${labelText}"\n`)
        const userVal = await ask('  Your answer (or press Enter to skip):')
        if (userVal) {
          try {
            await input.fill(userVal)
            asked.push({ label: labelText, value: userVal, source: 'user_input' })
            const abKey = findAnswerBankKey(labelText) ?? this.slugify(labelText)
            answerBankUpdates[abKey] = userVal
          } catch { /* ignore */ }
        } else {
          skipped.push({ label: labelText, reason: 'User skipped' })
        }
        continue
      }

      // Short text input unknown → ask
      const required = await input.getAttribute('required')
      if (required !== null) {
        process.stdout.write(`\n  Required field: "${labelText}"\n`)
        const userVal = await ask('  Your answer (or press Enter to skip):')
        if (userVal) {
          try {
            await input.fill(userVal)
            asked.push({ label: labelText, value: userVal, source: 'user_input' })
            const abKey = findAnswerBankKey(labelText) ?? this.slugify(labelText)
            answerBankUpdates[abKey] = userVal
          } catch { /* ignore */ }
        } else {
          skipped.push({ label: labelText, reason: 'User skipped required field' })
        }
      } else {
        skipped.push({ label: labelText, reason: 'Unknown optional field' })
      }
    }

    // Select dropdowns
    for (const select of selects) {
      const labelText = await this.getLabelText(page, select)
      if (!labelText) continue

      // Try answer bank
      const abMatch = matchFieldToAnswerBank(labelText, answerBank)
      if (abMatch) {
        try {
          await select.selectOption({ label: abMatch.value })
          filled.push({ label: labelText, value: abMatch.value, source: 'answer_bank' })
          continue
        } catch {
          // Try value match
          try {
            await select.selectOption({ value: abMatch.value })
            filled.push({ label: labelText, value: abMatch.value, source: 'answer_bank' })
            continue
          } catch { /* ignore */ }
        }
      }

      // Get available options and ask user
      const options = await select.locator('option').allTextContents()
      const filteredOptions = options.filter(o => o.trim() && o.trim() !== '--' && o.trim() !== 'Select...')
      if (filteredOptions.length === 0) {
        skipped.push({ label: labelText, reason: 'No options available' })
        continue
      }

      const required = await select.getAttribute('required')
      if (required !== null || filteredOptions.length <= 10) {
        process.stdout.write(`\n  Dropdown: "${labelText}"\n`)
        const chosen = await askChoice('  Select an option:', filteredOptions)
        if (chosen) {
          try {
            await select.selectOption({ label: chosen })
            asked.push({ label: labelText, value: chosen, source: 'user_input' })
            const abKey = findAnswerBankKey(labelText) ?? this.slugify(labelText)
            answerBankUpdates[abKey] = chosen
          } catch { /* ignore */ }
        }
      } else {
        skipped.push({ label: labelText, reason: 'Unknown dropdown' })
      }
    }

    // Radio groups
    for (const group of radioGroups) {
      const { name, labelText, options } = group

      const abMatch = matchFieldToAnswerBank(labelText, answerBank)
      if (abMatch) {
        try {
          const radio = page.locator(`input[type="radio"][name="${name}"][value="${abMatch.value}"]`)
          if (await radio.count() > 0) {
            await radio.first().check()
            filled.push({ label: labelText, value: abMatch.value, source: 'answer_bank' })
            continue
          }
        } catch { /* ignore */ }
      }

      process.stdout.write(`\n  Radio group: "${labelText}"\n`)
      const chosen = await askChoice('  Select an option:', options)
      if (chosen) {
        try {
          const radio = page.locator(`input[type="radio"][name="${name}"][value="${chosen}"]`)
          if (await radio.count() > 0) {
            await radio.first().check()
          } else {
            // Try by label text
            await page.locator(`input[type="radio"][name="${name}"]`).filter({ hasText: chosen }).first().check()
          }
          asked.push({ label: labelText, value: chosen, source: 'user_input' })
          const abKey = findAnswerBankKey(labelText) ?? this.slugify(labelText)
          answerBankUpdates[abKey] = chosen
        } catch { /* ignore */ }
      } else {
        skipped.push({ label: labelText, reason: 'User skipped radio group' })
      }
    }
  }

  private async getRadioGroups(
    page: Page
  ): Promise<Array<{ name: string; labelText: string; options: string[] }>> {
    try {
      return await page.evaluate(() => {
        const radios = document.querySelectorAll('input[type="radio"]')
        const groups: Record<string, { options: string[]; labelText: string }> = {}

        for (const radio of radios) {
          const name = (radio as HTMLInputElement).name
          if (!name) continue
          if (!groups[name]) {
            // Find the group label
            const fieldset = radio.closest('fieldset')
            const legend = fieldset?.querySelector('legend')?.textContent?.trim() ?? ''
            const parentDiv = radio.closest('.field, .form-field, .question-field, div[class*="field"]')
            const label = parentDiv?.querySelector('label:not([for]),.label,h4,h5')?.textContent?.trim() ?? legend
            groups[name] = { options: [], labelText: label }
          }
          const val = (radio as HTMLInputElement).value
          if (val) groups[name].options.push(val)
        }

        return Object.entries(groups).map(([name, g]) => ({ name, ...g }))
      })
    } catch {
      return []
    }
  }

  private slugify(text: string): string {
    return text.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 50)
  }
}
