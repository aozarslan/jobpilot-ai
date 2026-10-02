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
import { ask, askChoice, askGeneratedAnswer, askWithTurkish, askChoiceWithTurkish, askConfirm } from '../ask'
import { generateCustomAnswer, translateQuestion, translateAnswer, translateOptions } from '../api-client'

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

    // ── Fill known fields by ID ───────────────────────────────────────────────

    // First name
    await this.fillById(page, '#first_name', profile.first_name, 'First Name', filled, asked, skipped)
    // Last name
    await this.fillById(page, '#last_name', profile.last_name, 'Last Name', filled, asked, skipped)
    // Email
    await this.fillById(page, '#email', profile.email, 'Email', filled, asked, skipped)
    // Phone
    await this.fillById(page, '#phone', profile.phone, 'Phone', filled, asked, skipped)

    // Location — Greenhouse uses an autocomplete combobox for this field
    const locEl = page.locator('#job_application_location')
    if (await locEl.count() > 0) {
      const comboVal = await this.fillCombobox(
        page, locEl,
        [profile.location, 'Istanbul', 'Turkey'].filter(Boolean),
        'Location', filled, 'profile'
      )
      if (!comboVal) {
        // No confident match — show option list and ask before falling back to plain fill
        const comboOptions = await this.getComboboxOptions(page, locEl)
        if (comboOptions.length > 0) {
          process.stdout.write('\n  Location combobox — no match found\n')
          const chosen = await askChoice('  Select an option (or press Enter to type freely):', comboOptions)
          if (chosen) {
            const sel = await this.fillCombobox(page, locEl, [chosen], 'Location', asked, 'user_input')
            const val = sel ?? chosen
            if (!sel) {
              await locEl.fill(chosen).catch(() => {})
              asked.push({ label: 'Location', value: chosen, source: 'user_input' })
            }
            answerBankUpdates['location_city'] = val
          } else {
            // User pressed Enter with no selection — try plain fill as last resort
            const ok = await locEl.fill(profile.location).then(() => true).catch(() => false)
            if (ok && profile.location) {
              filled.push({ label: 'Location', value: profile.location, source: 'profile' })
            } else {
              skipped.push({ label: 'Location', reason: 'User skipped' })
            }
          }
        } else {
          // No dropdown at all — plain fill
          const ok = await locEl.fill(profile.location).then(() => true).catch(() => false)
          if (ok && profile.location) {
            filled.push({ label: 'Location', value: profile.location, source: 'profile' })
          } else {
            process.stdout.write('\n  Required field: "Location"\n')
            const userVal = await ask('  Your location (e.g. Istanbul, Türkiye):')
            if (userVal) {
              await locEl.fill(userVal).catch(() => {})
              asked.push({ label: 'Location', value: userVal, source: 'user_input' })
              answerBankUpdates['location_city'] = userVal
            } else {
              skipped.push({ label: 'Location', reason: 'User skipped' })
            }
          }
        }
      }
    }

    // LinkedIn
    await this.fillById(page, '#linkedin_profile', profile.linkedin_url, 'LinkedIn', filled, asked, skipped)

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

    // ── Education section (ask for confirmation before filling) ───────────────
    await this.fillEducationSection(page, answerBank, answerBankUpdates, filled, asked, skipped)

    return { filled, asked, skipped, answerBankUpdates, aiPolicyDetected: policyScan.found ? policyScan.policyText : undefined }
  }

  // ── Helpers ─────────────────────────────────────────────────────────────────

  /**
   * Fill a field by CSS selector. If the field has a value (profile or answer bank), fills it.
   * If no value is available and the field is present, asks the user.
   */
  private async fillById(
    page: Page,
    selector: string,
    value: string,
    label: string,
    filled: FilledField[],
    asked: FilledField[],
    skipped: SkippedField[]
  ): Promise<void> {
    const el = page.locator(selector)
    if (await el.count() === 0) return  // field not on this form, ignore silently

    if (value) {
      try {
        await el.fill(value)
        filled.push({ label, value, source: 'profile' })
        return
      } catch { /* fall through to ask */ }
    }

    // Field is present but we have no value — ask
    process.stdout.write(`\n  Required field: "${label}"\n`)
    const userVal = await ask('  Your answer (or press Enter to skip):')
    if (userVal) {
      try {
        await el.fill(userVal)
        asked.push({ label, value: userVal, source: 'user_input' })
      } catch {
        skipped.push({ label, reason: 'fill() threw after user input' })
      }
    } else {
      skipped.push({ label, reason: 'User skipped' })
    }
  }

  private async uploadFile(
    page: Page,
    filePath: string,
    labelHints: string[],
    fieldLabel: string,
    filled: FilledField[]
  ): Promise<boolean> {
    const fileInputs = await page.locator('input[type="file"]').all()
    for (const input of fileInputs) {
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
      const ariaLabel = await locator.getAttribute('aria-label')
      if (ariaLabel) return ariaLabel

      const id = await locator.getAttribute('id')
      if (id) {
        const label = page.locator(`label[for="${id}"]`)
        const count = await label.count()
        if (count > 0) return await label.first().innerText()
      }

      const parentLabel = await locator.evaluate((el: Element) => {
        const parent = el.closest('.field, .form-field, .application-field, div')
        if (!parent) return ''
        const label = parent.querySelector('label')
        return label?.textContent?.trim() ?? ''
      })
      if (parentLabel) return parentLabel

      // placeholder as last resort
      const placeholder = await locator.getAttribute('placeholder')
      if (placeholder) return placeholder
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
    skipped: SkippedField[],
    aiPolicyMode: boolean
  ): Promise<{ question: string; options: string[] } | null> {
    const handledSelectors = ['#first_name', '#last_name', '#email', '#phone', '#job_application_location', '#linkedin_profile']
    const inputs = await page.locator('input[type="text"], input[type="url"], input[type="number"], textarea').all()
    const selects = await page.locator('select').all()
    const radioGroups = await this.getRadioGroups(page)

    // Text/URL inputs and textareas
    for (const input of inputs) {
      const id = await input.getAttribute('id')
      if (id && handledSelectors.includes(`#${id}`)) continue
      const inputType = await input.getAttribute('type') ?? 'text'
      if (['file', 'hidden', 'submit', 'button'].includes(inputType)) continue

      // Skip fields inside the Education section — handled by fillEducationSection
      const inEducation = await input.evaluate((el: Element) =>
        !!el.closest('#education, .education-row, .education-entry, [id*="s2ed"]')
      ).catch(() => false)
      if (inEducation) continue

      const labelText = await this.getLabelText(page, input)
      if (!labelText) continue

      const tagName = await input.evaluate((el: Element) => el.tagName.toLowerCase())
      const isTextarea = tagName === 'textarea'

      // Profile match (80-char guard in matchFieldToProfile prevents essay question false matches)
      const profileValue = matchFieldToProfile(labelText, profile)
      if (profileValue) {
        try {
          await input.fill(profileValue)
          filled.push({ label: labelText, value: profileValue, source: 'profile' })
          continue
        } catch { /* ignore */ }
      }

      const abMatch = matchFieldToAnswerBank(labelText, answerBank)

      // Textarea: always go through Turkish flow (pass existing answer bank value for confirmation)
      if (isTextarea) {
        if (aiPolicyMode) {
          // AI policy: skip generation/translation, show label, leave field empty
          const trQ = await translateQuestion(labelText).catch(() => labelText)
          process.stdout.write(`\n  [${labelText}] — yazman gerekiyor (AI policy)\n`)
          process.stdout.write(`  TR: ${trQ}\n`)
          skipped.push({ label: labelText, reason: 'ai_policy_manual' })
          continue
        }

        // Normal mode: ask with Turkish flow — existing answer bank entry shown for confirmation
        const trQ = await translateQuestion(labelText).catch(() => labelText)
        const translateFn = (tr: string) => translateAnswer(tr, labelText, job.title, job.company_name)
        const generateFn = () => generateCustomAnswer(labelText, job.title, job.company_name)
        const answer = await askWithTurkish(labelText, trQ, translateFn, generateFn, abMatch?.value)
        if (answer !== null) {
          try {
            await input.fill(answer)
            filled.push({ label: labelText, value: answer, source: 'user_input' })
            const abKey = findAnswerBankKey(labelText) ?? this.slugify(labelText)
            answerBankUpdates[abKey] = answer
          } catch { /* ignore */ }
        } else {
          skipped.push({ label: labelText, reason: 'User skipped' })
        }
        continue
      }

      // Non-textarea: answer bank auto-fill
      if (abMatch) {
        try {
          await input.fill(abMatch.value)
          filled.push({ label: labelText, value: abMatch.value, source: 'answer_bank' })
          continue
        } catch { /* ignore */ }
      }

      // Short text input — ask if required, otherwise skip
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
      // Skip education selects — handled by fillEducationSection
      const inEducation = await select.evaluate((el: Element) =>
        !!el.closest('#education, .education-row, .education-entry, [id*="s2ed"]')
      ).catch(() => false)
      if (inEducation) continue

      const labelText = await this.getLabelText(page, select)
      if (!labelText) continue

      const abMatch = matchFieldToAnswerBank(labelText, answerBank, 'select')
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
      if (filteredOptions.length === 0) {
        skipped.push({ label: labelText, reason: 'No options available' })
        continue
      }

      // Always ask — never silently skip a dropdown with visible options
      process.stdout.write(`\n  Dropdown: "${labelText}"\n`)
      const { question: trQ2, options: trOpts2 } = await translateOptions(labelText, filteredOptions).catch(() => ({ question: labelText, options: filteredOptions }))
      const chosen = await askChoiceWithTurkish(`  Select an option (or press Enter to skip):`, filteredOptions, trQ2, trOpts2)
      if (chosen) {
        try {
          await select.selectOption({ label: chosen })
          asked.push({ label: labelText, value: chosen, source: 'user_input' })
          const abKey = findAnswerBankKey(labelText) ?? this.slugify(labelText)
          answerBankUpdates[abKey] = chosen
        } catch { /* ignore */ }
      }
    }

    // Radio groups
    for (const group of radioGroups) {
      const { name, labelText, options } = group

      const abMatch = matchFieldToAnswerBank(labelText, answerBank, 'radio')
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
      const { question: trQ3, options: trOpts3 } = await translateOptions(labelText, options).catch(() => ({ question: labelText, options }))
      const chosen = await askChoiceWithTurkish('  Select an option:', options, trQ3, trOpts3)
      if (chosen) {
        try {
          const radio = page.locator(`input[type="radio"][name="${name}"][value="${chosen}"]`)
          if (await radio.count() > 0) {
            await radio.first().check()
          } else {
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

    // ── Residency / hiring-locations eligibility check ───────────────────────
    // If a select/combobox asks "do you reside in our hiring locations?" and
    // Turkey/Türkiye is not among the options, the job is geo-restricted.
    const residencyResult = await this.checkResidencyEligibility(page)
    if (residencyResult) {
      process.stdout.write(`\n\x1b[31m  ✗ RESIDENCY CHECK FAILED\x1b[0m\n`)
      process.stdout.write(`\x1b[31m  Question: "${residencyResult.question}"\x1b[0m\n`)
      process.stdout.write(`\x1b[31m  Listed locations: ${residencyResult.options.slice(0, 8).join(', ')}${residencyResult.options.length > 8 ? '…' : ''}\x1b[0m\n`)
      process.stdout.write(`\x1b[31m  Turkey/Türkiye is NOT in the list — job is geo-restricted.\x1b[0m\n`)
      // Return residency failure signal to caller (fill() will build the full FillResult)
      return residencyResult
    }

    // ── Checkbox groups (multi-select) ────────────────────────────────────────
    const checkboxGroups = await this.getCheckboxGroups(page)
    for (const group of checkboxGroups) {
      const { name, labelText, options } = group
      if (!labelText || options.length === 0) continue

      const abMatch = matchFieldToAnswerBank(labelText, answerBank)
      const storedValues = abMatch?.value
        ? abMatch.value.split(',').map((s: string) => s.trim()).filter(Boolean)
        : []

      process.stdout.write(`\n  Checkboxes: "${labelText}"\n`)
      const { question: trQCb, options: trOptsCb } = await translateOptions(labelText, options).catch(() => ({ question: labelText, options }))
      process.stdout.write(`  TR: ${trQCb}\n`)

      if (storedValues.length > 0) {
        process.stdout.write(`  Kayıtlı: ${storedValues.join(', ')}\n`)
        const choice = await ask('  Enter=kullan · n=yeniden seç · s=geç:')
        if (choice.trim() === '') {
          for (const opt of storedValues) {
            const cb = page.locator(`input[type="checkbox"][name="${name}"][value="${opt}"]`)
            if (await cb.count() > 0) await cb.first().check().catch(() => {})
          }
          filled.push({ label: labelText, value: storedValues.join(', '), source: 'answer_bank' })
          continue
        }
        if (choice.trim().toLowerCase() === 's') {
          skipped.push({ label: labelText, reason: 'User skipped' })
          continue
        }
        // 'n' or anything else → fall through to selection UI below
      }

      options.forEach((opt, i) => {
        process.stdout.write(`  ${i + 1}. ${opt}`)
        if (trOptsCb[i] && trOptsCb[i] !== opt) process.stdout.write(`  (${trOptsCb[i]})`)
        process.stdout.write('\n')
      })
      const input = await ask('  Seçimleri virgülle girin (örn: 1,3) — geçmek için Enter:')
      if (!input.trim()) {
        skipped.push({ label: labelText, reason: 'User skipped' })
        continue
      }
      const indices = input.split(',')
        .map((s: string) => parseInt(s.trim(), 10) - 1)
        .filter((i: number) => i >= 0 && i < options.length)
      const chosen = indices.map((i: number) => options[i])
      for (const opt of chosen) {
        const cb = page.locator(`input[type="checkbox"][name="${name}"][value="${opt}"]`)
        if (await cb.count() > 0) await cb.first().check().catch(() => {})
      }
      if (chosen.length > 0) {
        asked.push({ label: labelText, value: chosen.join(', '), source: 'user_input' })
        const abKey = findAnswerBankKey(labelText) ?? this.slugify(labelText)
        answerBankUpdates[abKey] = chosen.join(', ')
      } else {
        skipped.push({ label: labelText, reason: 'No valid selection made' })
      }
    }

    // ── Single boolean checkboxes ─────────────────────────────────────────────
    const singleCheckboxes = await this.getSingleCheckboxes(page)
    for (const { name, labelText } of singleCheckboxes) {
      if (!labelText) continue

      const abMatch = matchFieldToAnswerBank(labelText, answerBank)
      const storedYes = abMatch?.value &&
        ['yes', 'true', '1', 'checked'].includes(abMatch.value.toLowerCase())

      if (storedYes) {
        const cb = page.locator(`input[type="checkbox"][name="${name}"]`)
        if (await cb.count() > 0) await cb.first().check().catch(() => {})
        filled.push({ label: labelText, value: 'checked', source: 'answer_bank' })
        continue
      }

      const trQ = await translateQuestion(labelText).catch(() => labelText)
      process.stdout.write(`\n  Onay kutusu: "${labelText}"\n`)
      process.stdout.write(`  TR: ${trQ}\n`)
      const confirm = await ask('  İşaretle? (y=evet · Enter=geç):')
      if (confirm.trim().toLowerCase() === 'y') {
        const cb = page.locator(`input[type="checkbox"][name="${name}"]`)
        if (await cb.count() > 0) await cb.first().check().catch(() => {})
        asked.push({ label: labelText, value: 'checked', source: 'user_input' })
        const abKey = findAnswerBankKey(labelText) ?? this.slugify(labelText)
        answerBankUpdates[abKey] = 'yes'
      } else {
        skipped.push({ label: labelText, reason: 'User chose not to check' })
      }
    }

    return null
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

  private async getCheckboxGroups(
    page: Page
  ): Promise<Array<{ name: string; labelText: string; options: string[] }>> {
    try {
      return await page.evaluate(() => {
        const cbs = document.querySelectorAll(
          'input[type="checkbox"]:not([id*="s2ed"]):not([name*="education"])'
        )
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
        // Only return groups with 2+ options (single checkboxes handled separately)
        return Object.entries(groups)
          .filter(([, g]) => g.count >= 2)
          .map(([name, g]) => ({ name, labelText: g.labelText, options: g.options }))
      })
    } catch {
      return []
    }
  }

  private async getSingleCheckboxes(
    page: Page
  ): Promise<Array<{ name: string; labelText: string }>> {
    try {
      return await page.evaluate(() => {
        const cbs = document.querySelectorAll(
          'input[type="checkbox"]:not([id*="s2ed"]):not([name*="education"])'
        )
        const counts: Record<string, number> = {}
        for (const cb of cbs) {
          const name = (cb as HTMLInputElement).name
          if (name) counts[name] = (counts[name] ?? 0) + 1
        }
        const singles: Array<{ name: string; labelText: string }> = []
        const seen = new Set<string>()
        for (const cb of cbs) {
          const name = (cb as HTMLInputElement).name
          if (!name || counts[name] !== 1 || seen.has(name)) continue
          seen.add(name)
          const id = (cb as HTMLInputElement).id
          const labelEl = id ? document.querySelector(`label[for="${id}"]`) : null
          const parentDiv = cb.closest('.field, .form-field, .question-field, div[class*="field"]')
          const labelFromParent = parentDiv?.querySelector('label, .label, p')?.textContent?.trim() ?? ''
          const labelText = (labelEl?.textContent?.trim() ?? labelFromParent).replace(/\s+/g, ' ')
          singles.push({ name, labelText })
        }
        return singles
      })
    } catch {
      return []
    }
  }

  private async fillEducationSection(
    page: Page,
    answerBank: Record<string, string>,
    answerBankUpdates: Record<string, string>,
    filled: FilledField[],
    asked: FilledField[],
    skipped: SkippedField[]
  ): Promise<void> {
    // Detect if an education section exists on this form
    const hasEdu = await page.locator(
      '#education, input[id^="s2ed_"], input[id*="school_name"], select[id*="degree"]'
    ).count() > 0
    if (!hasEdu) return

    process.stdout.write('\n  ── Eğitim Bölümü ─────────────────────────────────────\n')
    const confirm = await askConfirm('  Greenhouse eğitim bölümünü doldurmak ister misin?')
    if (!confirm) {
      skipped.push({ label: 'Education section', reason: 'User skipped' })
      return
    }

    // School name (text input or combobox)
    const schoolInput = page.locator(
      'input[id*="school_name"], input[name*="school_name"]'
    ).first()
    if (await schoolInput.count() > 0) {
      const stored = answerBank['education_school'] ?? ''
      if (stored) {
        await schoolInput.fill(stored).catch(() => {})
        filled.push({ label: 'School Name', value: stored, source: 'answer_bank' })
      } else {
        process.stdout.write('\n  Okul adı (örn. Middle East Technical University):\n')
        const val = await ask('  Okul:')
        if (val.trim()) {
          await schoolInput.fill(val.trim()).catch(() => {})
          asked.push({ label: 'School Name', value: val.trim(), source: 'user_input' })
          answerBankUpdates['education_school'] = val.trim()
        }
      }
    }

    // Degree type (select)
    const degreeSelect = page.locator(
      'select[id*="degree"], select[name*="degree"]'
    ).first()
    if (await degreeSelect.count() > 0) {
      const stored = answerBank['education_degree'] ?? ''
      const opts = (await degreeSelect.locator('option').allTextContents())
        .filter(o => o.trim() && !['--', 'select...', 'please select'].includes(o.trim().toLowerCase()))

      if (stored) {
        const ok = await degreeSelect.selectOption({ label: stored }).then(() => true).catch(() => false)
        if (ok) {
          filled.push({ label: 'Degree', value: stored, source: 'answer_bank' })
        }
      }
      if (!stored || !(await degreeSelect.inputValue().catch(() => ''))) {
        const { question: trQ, options: trOpts } = await translateOptions('Degree type', opts)
          .catch(() => ({ question: 'Mezuniyet derecesi', options: opts }))
        const chosen = await askChoiceWithTurkish('  Derece seç:', opts, trQ, trOpts)
        if (chosen) {
          await degreeSelect.selectOption({ label: chosen }).catch(() => {})
          asked.push({ label: 'Degree', value: chosen, source: 'user_input' })
          answerBankUpdates['education_degree'] = chosen
        }
      }
    }

    // Discipline / Major
    const disciplineInput = page.locator(
      'input[id*="discipline"], input[name*="discipline"]'
    ).first()
    if (await disciplineInput.count() > 0) {
      const stored = answerBank['education_discipline'] ?? ''
      if (stored) {
        await disciplineInput.fill(stored).catch(() => {})
        filled.push({ label: 'Major/Discipline', value: stored, source: 'answer_bank' })
      } else {
        process.stdout.write('\n  Bölüm/Major (örn. Computer Engineering):\n')
        const val = await ask('  Major:')
        if (val.trim()) {
          await disciplineInput.fill(val.trim()).catch(() => {})
          asked.push({ label: 'Major/Discipline', value: val.trim(), source: 'user_input' })
          answerBankUpdates['education_discipline'] = val.trim()
        }
      }
    }

    // Start year
    const startYearSelect = page.locator(
      'select[id*="start_year"], select[name*="start_year"]'
    ).first()
    if (await startYearSelect.count() > 0) {
      const stored = answerBank['education_start_year'] ?? ''
      const opts = (await startYearSelect.locator('option').allTextContents())
        .filter(o => o.trim() && o.trim() !== '--')
      if (stored && opts.includes(stored)) {
        await startYearSelect.selectOption({ label: stored }).catch(() => {})
        filled.push({ label: 'Start Year', value: stored, source: 'answer_bank' })
      } else {
        const chosen = await askChoiceWithTurkish('  Başlangıç yılı:', opts, 'Başlangıç yılı', null)
        if (chosen) {
          await startYearSelect.selectOption({ label: chosen }).catch(() => {})
          asked.push({ label: 'Start Year', value: chosen, source: 'user_input' })
          answerBankUpdates['education_start_year'] = chosen
        }
      }
    }

    // End year
    const endYearSelect = page.locator(
      'select[id*="end_year"], select[name*="end_year"]'
    ).first()
    if (await endYearSelect.count() > 0) {
      const stored = answerBank['education_end_year'] ?? ''
      const opts = (await endYearSelect.locator('option').allTextContents())
        .filter(o => o.trim() && o.trim() !== '--')
      if (stored && opts.includes(stored)) {
        await endYearSelect.selectOption({ label: stored }).catch(() => {})
        filled.push({ label: 'End Year', value: stored, source: 'answer_bank' })
      } else {
        const chosen = await askChoiceWithTurkish('  Bitiş / mezuniyet yılı:', opts, 'Bitiş yılı', null)
        if (chosen) {
          await endYearSelect.selectOption({ label: chosen }).catch(() => {})
          asked.push({ label: 'End Year', value: chosen, source: 'user_input' })
          answerBankUpdates['education_end_year'] = chosen
        }
      }
    }
  }

  private slugify(text: string): string {
    return text.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 50)
  }

  /**
   * Scan the current page for residency/location eligibility questions.
   * Returns { question, options } if a question excludes Turkey/Türkiye, else null.
   */
  private async checkResidencyEligibility(
    page: Page
  ): Promise<{ question: string; options: string[] } | null> {
    const RESIDENCY_PATTERNS = [
      'reside', 'residence', 'residing', 'remain in',
      'hiring location', 'eligible location', 'authorized location',
      'work location', 'based in our', 'located in our',
    ]
    const TURKEY_TERMS = ['turkey', 'türkiye', 'istanbul', 'tr', 'turkish']

    // Check select dropdowns
    const selects = await page.locator('select').all()
    for (const select of selects) {
      const labelText = (await this.getLabelText(page, select)).toLowerCase()
      if (!RESIDENCY_PATTERNS.some(p => labelText.includes(p))) continue

      const opts = await select.locator('option').allTextContents()
      const filteredOpts = opts.map(o => o.trim()).filter(Boolean)
      if (filteredOpts.length < 2) continue

      const hasTurkey = filteredOpts.some(o => TURKEY_TERMS.some(t => o.toLowerCase().includes(t)))
      if (!hasTurkey) {
        return { question: await this.getLabelText(page, select), options: filteredOpts }
      }
    }

    // Check radio groups
    try {
      const radioResult = await page.evaluate(() => {
        const patterns = [
          'reside', 'residence', 'residing', 'remain in',
          'hiring location', 'eligible location', 'authorized location',
          'work location', 'based in our', 'located in our',
        ]
        const turkeyTerms = ['turkey', 'türkiye', 'istanbul', 'turkish']
        const radios = document.querySelectorAll('input[type="radio"]')
        const groups: Record<string, { label: string; values: string[] }> = {}
        for (const r of radios) {
          const name = (r as HTMLInputElement).name
          if (!name) continue
          if (!groups[name]) {
            const fieldset = r.closest('fieldset')
            const legend = fieldset?.querySelector('legend')?.textContent?.trim() ?? ''
            const parent = r.closest('.field, .form-field, div[class*="field"]')
            const lbl = parent?.querySelector('label:not([for]), .label, h4, h5')?.textContent?.trim() ?? legend
            groups[name] = { label: lbl.toLowerCase(), values: [] }
          }
          const val = (r as HTMLInputElement).value
          if (val) groups[name].values.push(val)
        }
        for (const g of Object.values(groups)) {
          if (!patterns.some(p => g.label.includes(p))) continue
          if (g.values.length < 2) continue
          const hasTurkey = g.values.some(v => turkeyTerms.some(t => v.toLowerCase().includes(t)))
          if (!hasTurkey) return { question: g.label, options: g.values }
        }
        return null
      })
      if (radioResult) return radioResult
    } catch { /* best-effort */ }

    return null
  }
}
