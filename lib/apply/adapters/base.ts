/**
 * Base adapter interface for ATS form fillers.
 */
import type { Page, Locator } from 'playwright'
import type { QueueJob, ProfileData } from '../api-client'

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
    for (const candidate of candidates) {
      try {
        await locator.click()
        await locator.fill('')
        await locator.fill(candidate)
        await page.waitForTimeout(900)

        // Common dropdown option selectors
        const options = page.locator(
          '[role="option"], [role="listbox"] [role="option"], ' +
          'ul[role="listbox"] li, [class*="option"]:visible, ' +
          '[class*="suggestion"]:visible, [class*="autocomplete"] li:visible'
        )
        const count = await options.count()
        if (count === 0) continue // no dropdown for this candidate

        const normQ = candidate.toLowerCase()

        // Find best match: prefer options containing the query word
        for (let i = 0; i < Math.min(count, 30); i++) {
          const text = (await options.nth(i).textContent() ?? '').trim()
          if (!text) continue
          const normT = text.toLowerCase()
          if (normT.includes(normQ) || normQ.includes(normT) ||
              normT.includes('turkey') || normT.includes('türkiye') ||
              normT.includes('istanbul')) {
            await options.nth(i).click()
            await page.waitForTimeout(300)
            // Verify it stuck
            const stuck = await locator.inputValue().catch(() => text)
            const finalVal = stuck?.trim() || text
            filled.push({ label, value: finalVal, source })
            return finalVal
          }
        }

        // No exact match — pick first option as best guess
        const firstText = (await options.first().textContent() ?? '').trim()
        await options.first().click()
        await page.waitForTimeout(300)
        const stuck = await locator.inputValue().catch(() => firstText)
        const finalVal = stuck?.trim() || firstText
        filled.push({ label, value: finalVal, source })
        return finalVal
      } catch {
        // try next candidate
      }
    }
    return null // no dropdown appeared for any candidate
  }
}
