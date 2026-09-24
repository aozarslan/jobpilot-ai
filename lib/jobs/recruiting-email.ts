/**
 * Recruiting email validation rules (shared between finder script and API).
 *
 * Only explicitly published recruiting-specific addresses qualify.
 * General contact addresses (iletisim@, info@, contact@, hello@, etc.) are NOT allowed.
 */

/** Accepted recruiting-only prefixes */
export const RECRUITING_PREFIXES = [
  'ik',
  'insankaynaklari',
  'kariyer',
  'hr',
  'jobs',
  'careers',
  'recruitment',
  'recruiting',
] as const

/**
 * Explicitly blocked prefixes that look like recruiting but are general contact.
 * Checked before prefix match so they always lose.
 */
const BLOCKED_PREFIXES = [
  'iletisim',   // Turkish for "contact"
  'info',
  'contact',
  'hello',
  'hi',
  'hey',
  'support',
  'help',
  'team',
  'general',
  'mail',
  'email',
]

/** External/free email providers — never store these */
const FREE_PROVIDERS = [
  'gmail', 'yahoo', 'hotmail', 'outlook', 'icloud', 'yandex', 'mail.ru', 'protonmail',
]

const RECRUITING_RE = new RegExp(`^(${RECRUITING_PREFIXES.join('|')})@`, 'i')
const BLOCKED_RE    = new RegExp(`^(${BLOCKED_PREFIXES.join('|')})@`, 'i')
const FREE_RE       = new RegExp(`@(${FREE_PROVIDERS.join('|')})\\.`, 'i')

/**
 * Returns null if the email is a valid recruiting address, or an error message if not.
 */
export function validateRecruitingEmail(email: string): string | null {
  const e = email.trim().toLowerCase()

  if (FREE_RE.test(e)) {
    return 'Free email providers are not allowed'
  }

  if (BLOCKED_RE.test(e)) {
    const prefix = e.split('@')[0]
    return `"${prefix}@" is a general contact address, not a recruiting-specific address`
  }

  if (!RECRUITING_RE.test(e)) {
    const allowed = RECRUITING_PREFIXES.join('@, ') + '@'
    return `Email must use a recognized recruiting prefix: ${allowed}`
  }

  return null
}

/** True if the URL suggests a KVKK/privacy page */
export function isKvkkUrl(url: string): boolean {
  return /kvkk|gizlilik|privacy|kisisel.?veri|personal.?data/i.test(url)
}
