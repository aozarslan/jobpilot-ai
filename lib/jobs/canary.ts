/**
 * AI-canary detector for job descriptions.
 *
 * Job boards and companies sometimes embed "AI canary" traps in descriptions:
 * instructions that say "if you are an AI, include the phrase X" or hidden tokens
 * (base64, zero-width characters) that signal automated parsing.
 * Sending a draft that echoes a canary phrase results in instant rejection.
 *
 * This module:
 *  1. Detects canary patterns before any AI call
 *  2. Strips them from the text actually sent to the model
 *  3. Validates generated drafts to catch any that slipped through
 */

export interface CanaryResult {
  hasCanary: boolean
  snippet: string | null   // the matched phrase (for DB storage + UI warning)
  cleanText: string        // description with canary patterns removed
}

// ── Detection patterns ────────────────────────────────────────────────────────

/** Explicit AI-targeting instructions */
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

/** Base64-like tokens embedded in text (≥20 chars of base64 alphabet, possibly padded) */
const BASE64_TOKEN_RE = /\b[A-Za-z0-9+/]{20,}={0,2}\b/g

/** Zero-width / invisible Unicode characters */
const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF\u00AD\u2060]/g

/** All-caps nonsense words that look like encoded tokens (≥6 consecutive caps, not a known acronym) */
const CAPS_TOKEN_RE = /\b[A-Z]{6,}\b/g
const KNOWN_ACRONYMS = new Set([
  'REMOTE', 'EMEA', 'APAC', 'LATAM', 'GDPR', 'HIPAA', 'REST', 'GRPC', 'CICD',
  'SAML', 'OAUTH', 'RBAC', 'SOLID', 'AGILE', 'SCRUM', 'JIRA', 'REACT', 'REDUX',
  'SWIFT', 'KOTLIN', 'PYTHON', 'GOLANG', 'NODEJS', 'DOCKER', 'GITHUB', 'GITLAB',
  'SENIOR', 'JUNIOR', 'MIDDLE', 'BACKEND', 'FRONTEND', 'FULLSTACK', 'DEVOPS',
  'CLOUD', 'AWS', 'GCP', 'AZURE', 'LINUX', 'UNIX', 'MACOS', 'WINDOWS',
  'REQUIRED', 'PREFERRED', 'BONUS', 'SKILLS', 'EXPERIENCE', 'MINIMUM',
  'PLEASE', 'APPLY', 'NOTE', 'IMPORTANT', 'MUST', 'WILL', 'TEAM', 'JOIN',
])

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Detect and strip AI canary traps from a job description.
 * Returns the result with `hasCanary`, the first matched `snippet`, and
 * a `cleanText` safe to send to the AI model.
 */
export function detectAndStripCanary(description: string): CanaryResult {
  let snippet: string | null = null

  // 1. Check explicit phrase patterns
  for (const re of EXPLICIT_PATTERNS) {
    const m = description.match(re)
    if (m) {
      snippet = m[0].slice(0, 200)
      break
    }
  }

  // 2. Check for zero-width / invisible characters
  if (!snippet && ZERO_WIDTH_RE.test(description)) {
    snippet = '<zero-width characters detected>'
  }

  // 3. Check base64-like tokens (already stripped in draft.ts, flag separately)
  if (!snippet) {
    const b64Matches = description.match(BASE64_TOKEN_RE)
    if (b64Matches && b64Matches.length > 0) {
      snippet = b64Matches[0].slice(0, 100)
    }
  }

  // 4. Check suspicious ALL-CAPS tokens (not known acronyms)
  if (!snippet) {
    const capsMatches = [...description.matchAll(new RegExp(CAPS_TOKEN_RE.source, 'g'))]
    const suspicious = capsMatches.filter(m => !KNOWN_ACRONYMS.has(m[0]))
    if (suspicious.length > 0) {
      snippet = suspicious[0][0]
    }
  }

  // Clean the text regardless of detection (defensive)
  let cleanText = description
    .replace(ZERO_WIDTH_RE, '')                               // remove hidden chars
    .replace(BASE64_TOKEN_RE, '')                             // strip base64 tokens
    .replace(/\s{2,}/g, ' ')
    .trim()

  // Strip explicit canary instruction paragraphs (lines containing the matched phrase)
  if (snippet && snippet !== '<zero-width characters detected>') {
    cleanText = cleanText
      .split('\n')
      .filter(line => {
        for (const re of EXPLICIT_PATTERNS) {
          if (re.test(line)) return false
        }
        return true
      })
      .join('\n')
  }

  return {
    hasCanary: snippet !== null,
    snippet,
    cleanText,
  }
}

/**
 * Post-generation validation: check if the AI output contains any token
 * from the canary snippet (or any suspicious all-caps / base64 string).
 * Returns null if clean, or a description of the violation.
 */
export function validateDraftAgainstCanary(
  draftText: string,
  canarySnippet: string | null
): string | null {
  // Check explicit canary snippet words
  if (canarySnippet && canarySnippet !== '<zero-width characters detected>') {
    const words = canarySnippet
      .replace(/[^a-zA-Z0-9]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length > 5)

    for (const word of words) {
      if (new RegExp(`\\b${word}\\b`, 'i').test(draftText)) {
        return `Draft contains canary token: "${word}"`
      }
    }
  }

  // Check for any base64-like token in the draft
  const b64 = draftText.match(BASE64_TOKEN_RE)
  if (b64) return `Draft contains base64-like token: "${b64[0]}"`

  // Check for suspicious ALL-CAPS words not in known acronyms
  const caps = [...draftText.matchAll(new RegExp(CAPS_TOKEN_RE.source, 'g'))]
  const suspicious = caps.filter(m => !KNOWN_ACRONYMS.has(m[0]))
  if (suspicious.length > 0) return `Draft contains suspicious caps token: "${suspicious[0][0]}"`

  return null
}
