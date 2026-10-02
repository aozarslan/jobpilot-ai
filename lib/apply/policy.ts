/**
 * AI-content policy scanner for ATS forms.
 * Scans page text for language that disallows AI-generated answers.
 */
import type { Page } from 'playwright'

const AI_POLICY_TRIGGERS = [
  'use of ai', 'ai-generated', 'ai generated', 'generated content',
  'chatgpt', 'gpt-', 'language model', 'artificial intelligence tool',
  'will disqualify', 'own words', 'in your own words', 'plagiarism check',
  'automated writing', 'writing tools', 'generative ai', 'llm',
  'do not use ai', 'no ai tools', 'ai assistance', 'ai tool',
  'must be written by you',
]

export interface PolicyScan {
  found: boolean
  policyText: string   // the sentence(s) containing the policy language
  triggers: string[]   // which keywords matched
}

export async function scanForAIPolicy(page: Page): Promise<PolicyScan> {
  try {
    return await page.evaluate((triggers: string[]) => {
      const bodyText = document.body.innerText ?? ''
      const lowerBody = bodyText.toLowerCase()
      const triggered: string[] = []
      for (const t of triggers) {
        if (lowerBody.includes(t)) triggered.push(t)
      }
      if (triggered.length === 0) return { found: false, policyText: '', triggers: [] }

      // Collect sentences that contain a trigger
      const sentences = bodyText.split(/(?<=[.!?\n])/)
      const matchedSentences: string[] = []
      for (const s of sentences) {
        const sl = s.toLowerCase()
        if (triggers.some(t => sl.includes(t))) {
          const trimmed = s.trim().replace(/\s+/g, ' ')
          if (trimmed.length > 15 && trimmed.length < 600) {
            matchedSentences.push(trimmed)
          }
        }
      }

      return {
        found: true,
        policyText: matchedSentences.slice(0, 4).join('\n'),
        triggers: triggered,
      }
    }, AI_POLICY_TRIGGERS)
  } catch {
    return { found: false, policyText: '', triggers: [] }
  }
}
