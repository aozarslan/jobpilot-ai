/**
 * Workable ATS adapter.
 * Supports: apply.workable.com/{company}/j/{shortcode}
 *
 * The application form lives at the /application suffix of the job URL.
 * Workable renders a React SPA; fields are identified by label text since
 * class names are auto-generated.
 */
import type { Page } from 'playwright'
import * as fs from 'fs'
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

export class WorkableAdapter extends BaseAdapter {
  name = 'Workable'

  matches(url: string): boolean {
    return url.includes('apply.workable.com')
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

    // Ensure we land on the /application page
    const base = (job.direct_apply_url ?? job.apply_url ?? '').replace(/\/application\/?$/, '')
    const applyUrl = `${base}/application`
    await page.goto(applyUrl, { waitUntil: 'domcontentloaded', timeout: 30000 })

    // Wait for the form (Workable is a React SPA)
    try {
      await page.waitForSelector(
        'input[type="text"], input[type="email"], input[type="file"], button[type="submit"]',
        { timeout: 20000 }
      )
    } catch {
      skipped.push({ label: 'form', reason: 'Workable form did not load within 20s' })
      return { filled, asked, skipped, answerBankUpdates }
    }
    await page.waitForTimeout(1200)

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

    // ── All form fields (label-based matching) ────────────────────────────────

    const allInputs = await page.locator(
      'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="file"]):not([type="checkbox"]):not([type="radio"])'
    ).all()
    const allTextareas = await page.locator('textarea').all()
    const allSelects   = await page.locator('select').all()
    const allFiles     = await page.locator('input[type="file"]').all()

    // Text inputs
    for (const input of allInputs) {
      const labelText = await this.getLabelText(page, input)
      if (!labelText) continue

      // Combobox / autocomplete
      const role = await input.getAttribute('role')
      const ariaAuto = await input.getAttribute('aria-autocomplete')
      const placeholder = (await input.getAttribute('placeholder') ?? '').toLowerCase()
      const isCombo = role === 'combobox' || ariaAuto !== null || placeholder.includes('start typing') || placeholder.includes('search')

      if (isCombo) {
        const abMatch = matchFieldToAnswerBank(labelText, answerBank)
        if (abMatch) {
          const sel = await this.fillCombobox(page, input, [abMatch.value], labelText, filled, 'answer_bank')
          if (sel) continue
        }
        const profileVal = matchFieldToProfile(labelText, profile)
        const candidates = profileVal ? [profileVal, 'Turkey', 'Türkiye'] : ['Turkey', 'Türkiye']
        const sel = await this.fillCombobox(page, input, candidates, labelText, filled, profileVal ? 'profile' : 'answer_bank')
        if (sel) {
          answerBankUpdates[findAnswerBankKey(labelText) ?? 'country'] = sel
          continue
        }

        const opts = await this.getComboboxOptions(page, input)
        if (opts.length > 0) {
          process.stdout.write(`\n  Combobox: "${labelText}" — no match found\n`)
          const { question: trQ, options: trOpts } = await translateOptions(labelText, opts).catch(() => ({ question: labelText, options: opts }))
          const chosen = await askChoiceWithTurkish('  Select or Enter to skip:', opts, trQ, trOpts)
          if (chosen) {
            const s2 = await this.fillCombobox(page, input, [chosen], labelText, asked as FilledField[], 'user_input')
            const val = s2 ?? chosen
            if (!s2) { await input.fill(chosen).catch(() => {}); asked.push({ label: labelText, value: chosen, source: 'user_input' }) }
            answerBankUpdates[findAnswerBankKey(labelText) ?? this.slugify(labelText)] = val
          } else { skipped.push({ label: labelText, reason: 'User skipped combobox' }) }
        } else {
          process.stdout.write(`\n  Combobox: "${labelText}"\n`)
          const userVal = await ask('  Type a value to search, or Enter to skip:')
          if (userVal) {
            const s2 = await this.fillCombobox(page, input, [userVal], labelText, asked as FilledField[], 'user_input')
            if (!s2) { await input.fill(userVal).catch(() => {}); asked.push({ label: labelText, value: userVal, source: 'user_input' }) }
            answerBankUpdates[findAnswerBankKey(labelText) ?? this.slugify(labelText)] = s2 ?? userVal
          } else { skipped.push({ label: labelText, reason: 'User skipped combobox' }) }
        }
        continue
      }

      // Profile match
      const profileValue = matchFieldToProfile(labelText, profile)
      if (profileValue) {
        try { await input.fill(profileValue); filled.push({ label: labelText, value: profileValue, source: 'profile' }); continue } catch { /* ignore */ }
      }

      // Answer bank match
      const abMatch = matchFieldToAnswerBank(labelText, answerBank)
      if (abMatch) {
        try { await input.fill(abMatch.value); filled.push({ label: labelText, value: abMatch.value, source: 'answer_bank' }); continue } catch { /* ignore */ }
      }

      // Required unknown
      const required   = await input.getAttribute('required')
      const ariaReq    = await input.getAttribute('aria-required')
      if (required !== null || ariaReq === 'true') {
        process.stdout.write(`\n  Required: "${labelText}"\n`)
        const userVal = await ask('  Your answer (or Enter to skip):')
        if (userVal) {
          try { await input.fill(userVal); asked.push({ label: labelText, value: userVal, source: 'user_input' }); answerBankUpdates[findAnswerBankKey(labelText) ?? this.slugify(labelText)] = userVal } catch { /* ignore */ }
        } else { skipped.push({ label: labelText, reason: 'User skipped required field' }) }
      } else {
        skipped.push({ label: labelText, reason: 'Unknown optional field' })
      }
    }

    // Textareas
    for (const ta of allTextareas) {
      const labelText = await this.getLabelText(page, ta)
      if (!labelText) continue

      const norm = labelText.toLowerCase()
      if ((norm.includes('cover letter') || norm.includes('covering letter')) && coverLetter) {
        if (!aiPolicyMode) {
          try { await ta.fill(coverLetter); filled.push({ label: labelText, value: coverLetter.slice(0, 80) + '...', source: 'profile' }); continue } catch { /* ignore */ }
        } else {
          skipped.push({ label: labelText, reason: 'ai_policy_manual' }); continue
        }
      }

      const abMatch = matchFieldToAnswerBank(labelText, answerBank)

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
        try { await ta.fill(answer); filled.push({ label: labelText, value: answer, source: 'user_input' }); answerBankUpdates[findAnswerBankKey(labelText) ?? this.slugify(labelText)] = answer } catch { /* ignore */ }
      } else {
        skipped.push({ label: labelText, reason: 'User skipped' })
      }
    }

    // File inputs
    for (const input of allFiles) {
      const labelText = await this.getLabelText(page, input)
      const norm = labelText.toLowerCase()
      if (norm.includes('resume') || norm.includes('cv') || !labelText) {
        try { await input.setInputFiles(cvPath); filled.push({ label: labelText || 'Resume', value: path.basename(cvPath), source: 'profile' }) } catch { skipped.push({ label: labelText || 'Resume', reason: 'File upload failed' }) }
      } else if (norm.includes('cover letter') && coverLetter) {
        // Workable sometimes has a cover letter file upload
        const clPath = path.join(path.dirname(cvPath), 'cover_letter.txt')
        fs.writeFileSync(clPath, coverLetter, 'utf8')
        try { await input.setInputFiles(clPath); filled.push({ label: labelText, value: 'cover_letter.txt', source: 'profile' }) } catch { skipped.push({ label: labelText, reason: 'Cover letter upload failed' }) }
      } else {
        skipped.push({ label: labelText || 'File input', reason: 'Unknown file field' })
      }
    }

    // Selects
    for (const select of allSelects) {
      const labelText = await this.getLabelText(page, select)
      if (!labelText) continue

      const abMatch = matchFieldToAnswerBank(labelText, answerBank, 'select')
      if (abMatch) {
        const ok = await select.selectOption({ label: abMatch.value }).then(() => true).catch(async () =>
          select.selectOption({ value: abMatch.value }).then(() => true).catch(() => false)
        )
        if (ok) { filled.push({ label: labelText, value: abMatch.value, source: 'answer_bank' }); continue }
      }

      const options = (await select.locator('option').allTextContents())
        .filter(o => o.trim() && !['--', 'select...', 'please select'].includes(o.trim().toLowerCase()))
      if (options.length === 0) { skipped.push({ label: labelText, reason: 'No selectable options' }); continue }

      process.stdout.write(`\n  Dropdown: "${labelText}"\n`)
      const { question: trQ, options: trOpts } = await translateOptions(labelText, options).catch(() => ({ question: labelText, options }))
      const chosen = await askChoiceWithTurkish('  Select:', options, trQ, trOpts)
      if (chosen) {
        await select.selectOption({ label: chosen }).catch(() => {})
        asked.push({ label: labelText, value: chosen, source: 'user_input' })
        answerBankUpdates[findAnswerBankKey(labelText) ?? this.slugify(labelText)] = chosen
      }
    }

    // Residency check
    const residencyFail = await this.checkResidencyEligibility(page)
    if (residencyFail) {
      return {
        filled, asked, skipped, answerBankUpdates,
        aiPolicyDetected: policyScan.found ? policyScan.policyText : undefined,
        residencyCheckFailed: residencyFail,
      }
    }

    return { filled, asked, skipped, answerBankUpdates, aiPolicyDetected: policyScan.found ? policyScan.policyText : undefined }
  }

  // ── Helpers ───────────────────────────────────────────────────────────────────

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
        // Walk up to find a labelling ancestor — Workable wraps each field in a section
        const parent = el.closest('[class*="field"], [class*="question"], [class*="form-group"], section, div')
        if (!parent) return ''
        const lbl = parent.querySelector('label, [class*="label"], p > strong, strong')
        if (lbl?.textContent?.trim()) return lbl.textContent.trim()
        const p = parent.querySelector('p, span[class*="label"]')
        if (p?.textContent?.trim()) return p.textContent.trim()
        return ''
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

  private async checkResidencyEligibility(
    page: Page
  ): Promise<{ question: string; options: string[] } | null> {
    const RESIDENCY_PATTERNS = ['reside', 'residence', 'hiring location', 'eligible location', 'work location']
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
