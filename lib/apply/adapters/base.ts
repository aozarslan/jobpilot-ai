/**
 * Base adapter interface for ATS form fillers.
 */
import type { Page, Locator } from 'playwright'
import type { QueueJob, ProfileData } from '../api-client'

/**
 * Pure function: find the index of the best-matching option given a list of
 * dropdown option texts and candidate search strings (tried in order).
 * Returns the index of the first match, or null if no confident match found.
 * Does NOT fall back to index 0 — returns null when uncertain.
 */
export function matchComboboxOption(optionTexts: string[], candidates: string[]): number | null {
  for (const candidate of candidates) {
    const normQ = candidate.toLowerCase().trim()
    if (!normQ) continue
    for (let i = 0; i < optionTexts.length; i++) {
      const normT = optionTexts[i].toLowerCase().trim()
      if (!normT) continue
      if (normT.includes(normQ) || normQ.includes(normT)) {
        return i
      }
    }
  }
  return null
}

export interface FilledField {
  label: string
  value: string
  source: 'profile' | 'answer_bank' | 'generated' | 'user_input'
}

export interface SkippedField {
  label: string
  reason: string
}

export interface FillResult {
  filled: FilledField[]
  asked: FilledField[]
  skipped: SkippedField[]
  answerBankUpdates: Record<string, string>
  aiPolicyDetected?: string
  residencyCheckFailed?: { question: string; options: string[] }
}

export abstract class BaseAdapter {
  abstract name: string
  abstract matches(url: string): boolean
  abstract fill(
    page: Page,
    job: QueueJob,
    profile: ProfileData,
    answerBank: Record<string, string>,
    cvPath: string,
    coverLetter: string | null
  ): Promise<FillResult>

  /**
   * Fill a combobox/autocomplete field: type the value, wait for dropdown,
   * click the best-matching option. Returns the actual value selected, or null
   * if no dropdown appeared (caller should fall back to plain fill or ask user).
   *
   * Tries each candidate string in order; returns on first dropdown hit.
   */
  protected async fillCombobox(
    page: Page,
    locator: Locator,
    candidates: string[],   // values to try in order (e.g. ['Turkey', 'Türkiye'])
    label: string,
    filled: FilledField[],
    source: FilledField['source'] = 'answer_bank'
  ): Promise<string | null> {
    const optionSelector =
      '[role="option"], [role="listbox"] [role="option"], ' +
      'ul[role="listbox"] li, [class*="option"]:visible, ' +
      '[class*="suggestion"]:visible, [class*="autocomplete"] li:visible'

    for (const candidate of candidates) {
      try {
        await locator.click()
        await locator.fill('')
        await locator.fill(candidate)
        await page.waitForTimeout(900)

        const options = page.locator(optionSelector)
        const count = await options.count()
        if (count === 0) continue // no dropdown for this candidate

        // Collect visible option texts (up to 50)
        const texts: string[] = []
        for (let i = 0; i < Math.min(count, 50); i++) {
          texts.push((await options.nth(i).textContent() ?? '').trim())
        }

        const matchIdx = matchComboboxOption(texts, [candidate])
        if (matchIdx !== null) {
          await options.nth(matchIdx).click()
          await page.waitForTimeout(300)
          const stuck = await locator.inputValue().catch(() => texts[matchIdx])
          const finalVal = stuck?.trim() || texts[matchIdx]
          filled.push({ label, value: finalVal, source })
          return finalVal
        }

        // No confident match — close dropdown without selecting, try next candidate
        await locator.press('Escape')
        await page.waitForTimeout(200)
        await locator.fill('')
      } catch {
        // try next candidate
      }
    }
    return null // no dropdown appeared or no confident match for any candidate
  }

  /**
   * Open the combobox with an optional query, collect visible option texts, then close
   * without selecting anything. Useful for presenting the option list to the user.
   */
  protected async getComboboxOptions(page: Page, locator: Locator, query = ''): Promise<string[]> {
    try {
      await locator.click()
      if (query) await locator.fill(query)
      await page.waitForTimeout(600)
      const options = page.locator(
        '[role="option"], [role="listbox"] [role="option"], ' +
        'ul[role="listbox"] li, [class*="option"]:visible, ' +
        '[class*="suggestion"]:visible, [class*="autocomplete"] li:visible'
      )
      const count = await options.count()
      const texts: string[] = []
      for (let i = 0; i < Math.min(count, 50); i++) {
        const t = (await options.nth(i).textContent() ?? '').trim()
        if (t) texts.push(t)
      }
      await locator.press('Escape')
      await locator.fill('')
      return texts
    } catch {
      return []
    }
  }
}
