/**
 * AI-canary detector for job descriptions.
 *
 * Job boards sometimes embed "AI canary" traps: instructions that say
 * "if you are an AI, include the phrase X" or hidden tokens (base64,
 * zero-width characters) that signal automated parsing.
 * Sending a draft that echoes a canary phrase results in instant rejection.
 *
 * This module:
 *  1. Detects canary patterns before any AI call
 *  2. Strips them from the text actually sent to the model
 *  3. Validates generated drafts, flagging tokens only when absent from
 *     the candidate's own profile and the clean job description
 */

export interface CanaryResult {
  hasCanary: boolean
  snippet: string | null   // matched phrase (for DB storage + UI warning)
  cleanText: string        // description with canary patterns removed
}

// ── Detection patterns ────────────────────────────────────────────────────────

const EXPLICIT_PATTERNS: RegExp[] = [
  /\bif\s+you\s+(?:are|r)\s+(?:an?\s+)?(?:ai|llm|language\s+model|chatgpt|gpt|claude|robot|bot|automated)/i,
  /\b(?:if|when)\s+(?:an?\s+)?(?:ai|llm|language\s+model|chatgpt|assistant|automated\s+tool)\s+(?:is\s+)?(?:read|reads|parsing|processes)/i,
  /\binclude\s+the\s+(?:word|phrase|text|string|code|token)\b/i,
  /\bmention\s+the\s+(?:word|phrase|text|token|code)\b/i,
  /\bstart\s+your\s+(?:application|cover\s+letter|email|response)\s+with\b/i,
  /\bbegin\s+your\s+(?:application|cover\s+letter|email|response)\s+with\b/i,
  /\bwrite\s+the\s+(?:word|phrase|code|token)\b/i,
  /\bsay\s+the\s+(?:word|phrase|code)\b/i,
  /\bprove\s+you(?:'re|\s+are)\s+(?:human|not\s+(?:an?\s+)?(?:ai|bot|robot))\b/i,
  /\btest\s+(?:to\s+see\s+if\s+you\s+(?:are|r)\s+an?\s+ai)\b/i,
  /\bhuman\s+verification\s+code\b/i,
  /\banti.?ai\s+(?:filter|check|test|verification)\b/i,
]

/**
 * Base64-like tokens — used ONLY in post-generation validation, not for ingestion detection.
 * Must be standalone (not embedded in URLs or tech stacks):
 *   - Only [A-Za-z0-9+/] — no slashes next to letters like in URL paths
 *   - 24+ chars to reduce false positives (standard base64 block size)
 *   - Optional padding
 * NOT used in detectAndStripCanary (too many false positives: URL fragments, tech stacks)
 */
const BASE64_TOKEN_RE = /(?<![/\w])[A-Za-z0-9+]{24,}={0,2}(?![/\w])/g

/**
 * Zero-width / invisible Unicode characters.
 * Two variants to avoid stale `lastIndex` on repeated calls:
 *   - non-global for .test() (no lastIndex mutation)
 *   - global for .replace()
 */
const ZERO_WIDTH_TEST_RE  = /[\u200B-\u200D\uFEFF\u00AD\u2060]/
const ZERO_WIDTH_STRIP_RE = /[\u200B-\u200D\uFEFF\u00AD\u2060]/g

/** Suspicious ALL-CAPS words (≥6 chars) — used only in post-generation check */
const CAPS_TOKEN_RE = /\b[A-Z]{6,}\b/g

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Detect and strip AI canary traps from a job description.
 */
export function detectAndStripCanary(description: string): CanaryResult {
  let snippet: string | null = null

  // 1. Explicit phrase patterns
  for (const re of EXPLICIT_PATTERNS) {
    const m = description.match(re)
    if (m) { snippet = m[0].slice(0, 200); break }
  }

  // 2. Zero-width / invisible chars — strip silently; NOT a canary signal on their own.
  //    Boards like Fivetran add these as accessibility chars or tracking, but they
  //    don't actually instruct the AI to do anything. Only explicit instructions count.

  // Clean the text regardless of detection (defensive)
  let cleanText = description
    .replace(ZERO_WIDTH_STRIP_RE, '')
    .replace(/\s{2,}/g, ' ')
    .trim()

  // Strip lines containing explicit canary instructions
  if (snippet) {
    cleanText = cleanText
      .split('\n')
      .filter(line => !EXPLICIT_PATTERNS.some(re => re.test(line)))
      .join('\n')
  }

  return { hasCanary: snippet !== null, snippet, cleanText }
}

/**
 * Post-generation validation: flag a token in the draft only when it
 *  - appears in the canary snippet, OR
 *  - is absent from both the candidate's profile and the clean job description
 *
 * No hardcoded acronym list — context is the arbiter.
 *
 * @param draftText     cover_letter + email_body concatenated
 * @param canarySnippet matched canary phrase from detectAndStripCanary (or null)
 * @param knownText     safe reference: profileText + '\n' + cleanDescription
 */
export function validateDraftAgainstCanary(
  draftText: string,
  canarySnippet: string | null,
  knownText: string = ''
): string | null {
  // 1. Canary snippet words — always flag regardless of context
  if (canarySnippet && canarySnippet !== '<zero-width characters detected>') {
    const words = canarySnippet
      .replace(/[^a-zA-Z0-9]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length > 5)

    for (const word of words) {
      // Escape special regex chars to prevent injection / SyntaxError
      const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      if (new RegExp(`\\b${escaped}\\b`, 'i').test(draftText)) {
        return `Draft contains canary token: "${word}"`
      }
    }
  }

  // 2. Base64-like tokens: flag if absent from known context OR in canary snippet
  const b64InDraft = draftText.match(new RegExp(BASE64_TOKEN_RE.source, 'g')) ?? []
  for (const token of b64InDraft) {
    const inCanary = canarySnippet != null && canarySnippet.includes(token)
    if (inCanary || !knownText.includes(token)) {
      return `Draft contains base64-like token not found in context: "${token}"`
    }
  }

  // 3. Suspicious ALL-CAPS words: flag if absent from known context OR in canary snippet
  const capsInDraft = [...draftText.matchAll(new RegExp(CAPS_TOKEN_RE.source, 'g'))]
  for (const m of capsInDraft) {
    const token = m[0]
    const inCanary = canarySnippet != null && canarySnippet.includes(token)
    if (inCanary || !knownText.includes(token)) {
      return `Draft contains caps token not found in context: "${token}"`
    }
  }

  return null
}
