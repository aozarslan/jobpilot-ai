/**
 * Field label → profile/answer-bank mapper for ATS form filling.
 * Uses case-insensitive substring matching.
 */
import type { ProfileData } from './api-client'

// Profile fields → matching label fragments (case-insensitive)
const FIELD_MAP: Record<keyof Omit<ProfileData, 'answer_bank' | 'full_name'>, string[]> = {
  first_name:   ['first name', 'given name', 'first'],
  last_name:    ['last name', 'surname', 'family name'],
  email:        ['email', 'e-mail', 'email address'],
  phone:        ['phone', 'phone number', 'mobile', 'telephone'],
  location:     ['location', 'city', 'current location', 'where are you located', 'address'],
  linkedin_url: ['linkedin', 'linkedin url', 'linkedin profile'],
  github_url:   ['github', 'github url', 'github profile'],
}

// Keys that produce text/country/numeric values — not appropriate for radio groups (yes/no options)
const RADIO_UNSAFE_KEYS = new Set([
  'country', 'location_timezone', 'salary_expectations',
  'notice_period', 'heard_about', 'english_level', 'earliest_start_date',
])

// Visa/immigration/authorization-sensitive question patterns.
// Questions matching these should NEVER be auto-filled from profile values — only from
// exact answer-bank keys (work_authorization, visa_sponsorship_needed, etc.) or user input.
export const VISA_SENSITIVE_PATTERNS = [
  'visa', 'sponsor', 'sponsorship',
  'authorized to work', 'authorised to work',
  'work authorization', 'work authorisation',
  'work permit', 'right to work', 'work eligib',
  'employment eligib', 'immigration',
  'require.*work', 'need.*sponsor',
]

/** Returns true if the field label is about visa/immigration/work authorization. */
export function isVisaSensitiveQuestion(labelText: string): boolean {
  const norm = labelText.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').trim()
  return VISA_SENSITIVE_PATTERNS.some(p => {
    try { return new RegExp(p).test(norm) } catch { return norm.includes(p) }
  })
}

// Answer bank keys → label patterns
const ANSWER_BANK_FIELD_MAP: Record<string, string[]> = {
  work_authorization:      ['authorized to work', 'work authorization', 'legally authorized', 'right to work'],
  visa_sponsorship_needed: ['require sponsorship', 'need visa sponsorship', 'will you require', 'visa sponsorship required', 'visa sponsorship'],
  relocation_willing:      ['willing to relocate', 'open to relocation', 'relocation'],
  earliest_start_date:     ['start date', 'available start', 'when can you start', 'earliest start'],
  english_level:           ['english proficiency', 'english level', 'english skills'],
  notice_period:           ['notice period', 'notice', 'how soon'],
  salary_expectations:     ['salary', 'expected salary', 'compensation', 'salary expectations', 'desired salary'],
  heard_about:             ['how did you hear', 'referral', 'how did you find'],
  location_timezone:       ['timezone', 'time zone', 'what timezone'],
  country:                 ['country of permanent residence', 'country of residence', 'country of work', 'current country', 'country'],
  eeo_race:                ['race', 'ethnicity', 'eeo'],
  eeo_gender:              ['gender', 'sex', 'pronouns'],
  eeo_veteran:             ['veteran', 'military'],
  eeo_disability:          ['disability', 'disabled'],
  us_work_authorization:   ['us work authorization', 'authorized to work in the us', 'authorized to work in the united states'],
  eu_work_authorization:   ['eu work authorization', 'authorized to work in the eu', 'authorized to work in europe'],
  education_school:        ['school name', 'university', 'college', 'institution name'],
  education_degree:        ['degree type', 'highest degree', 'education level', 'degree level'],
  education_discipline:    ['field of study', 'major', 'discipline'],
  education_start_year:    ['education start year'],
  education_end_year:      ['graduation year', 'education end year'],
}

function normalize(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').trim()
}

/**
 * Try to match a form field label to a profile value.
 * Returns the value to fill, or null if no match.
 * Long labels (> 80 chars) are essay questions, not simple fields — skip.
 * Uses whole-word matching to avoid substring false positives (e.g. "city" in "ethnicity").
 * Visa-sensitive questions never get profile values (profile.location = "Istanbul, Türkiye"
 * must not appear in a work-authorization field).
 */
export function matchFieldToProfile(
  labelText: string,
  profile: ProfileData
): string | null {
  // Long labels are essay questions or paragraphs, not simple identity fields
  if (labelText.length > 80) return null

  // Visa/immigration questions: never auto-fill from profile
  if (isVisaSensitiveQuestion(labelText)) return null

  // Pad with spaces for whole-word boundary matching
  const norm = ` ${normalize(labelText)} `

  // Full name: "Name", "Full Name", "Your Name", "Applicant Name"
  const normTrimmed = norm.trim()
  if (['name', 'full name', 'your name', 'applicant name'].includes(normTrimmed)) {
    const fullName = `${profile.first_name} ${profile.last_name}`.trim()
    if (fullName) return fullName
  }

  for (const [key, patterns] of Object.entries(FIELD_MAP)) {
    for (const pattern of patterns) {
      if (norm.includes(` ${pattern} `) || norm.includes(` ${pattern}*`) || norm.endsWith(` ${pattern}`)) {
        const value = profile[key as keyof typeof FIELD_MAP]
        if (value && typeof value === 'string' && value.trim()) {
          return value
        }
      }
    }
  }

  return null
}

/**
 * Try to match a form field label to an answer bank entry.
 * Returns { key, value } or null.
 *
 * @param fieldType - the HTML field type context.
 *   'radio' → skips keys that produce text/country/numeric values (RADIO_UNSAFE_KEYS),
 *             because a radio group with yes/no options must never receive "Turkey" etc.
 */
export function matchFieldToAnswerBank(
  labelText: string,
  answerBank: Record<string, string>,
  fieldType?: 'text' | 'select' | 'radio' | 'combobox'
): { key: string; value: string } | null {
  const norm = normalize(labelText)

  for (const [key, patterns] of Object.entries(ANSWER_BANK_FIELD_MAP)) {
    // Radio groups: skip keys that produce non-boolean text values
    if (fieldType === 'radio' && RADIO_UNSAFE_KEYS.has(key)) continue

    for (const pattern of patterns) {
      if (norm.includes(normalize(pattern))) {
        const value = answerBank[key]
        if (value && value.trim()) {
          return { key, value }
        }
        // Key matched but no value — return key so caller knows to ask
        return null
      }
    }
  }

  return null
}

/**
 * Check if a label text matches any known answer bank key (even if value is empty).
 * Returns the key or null.
 */
export function findAnswerBankKey(labelText: string): string | null {
  const norm = normalize(labelText)
  for (const [key, patterns] of Object.entries(ANSWER_BANK_FIELD_MAP)) {
    for (const pattern of patterns) {
      if (norm.includes(normalize(pattern))) {
        return key
      }
    }
  }
  return null
}

/**
 * Format the Application Kit for display in terminal (stub adapters + canary warnings).
 */
export function printApplicationKit(
  profile: ProfileData,
  answerBank: Record<string, string>,
  coverLetter: string | null
): string {
  const lines: string[] = [
    '─────────────────────────────────────',
    'APPLICATION KIT',
    '─────────────────────────────────────',
    `Name:       ${profile.first_name} ${profile.last_name}`,
    `Email:      ${profile.email}`,
    `Phone:      ${profile.phone}`,
    `Location:   ${profile.location}`,
    `LinkedIn:   ${profile.linkedin_url}`,
    `GitHub:     ${profile.github_url}`,
    '',
    'ANSWER BANK:',
  ]

  for (const [k, v] of Object.entries(answerBank)) {
    if (v) lines.push(`  ${k}: ${v}`)
  }

  if (coverLetter) {
    lines.push('', 'COVER LETTER:', '─────────────────────────────────────', coverLetter)
  }

  lines.push('─────────────────────────────────────')
  return lines.join('\n')
}
