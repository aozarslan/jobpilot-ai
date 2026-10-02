import { describe, it, expect } from 'vitest'
import { matchComboboxOption } from '../lib/apply/adapters/base'
import { matchFieldToAnswerBank, matchFieldToProfile, isVisaSensitiveQuestion } from '../lib/apply/filler'

describe('matchComboboxOption', () => {
  it('returns index of exact match', () => {
    expect(matchComboboxOption(['Afghanistan', 'Turkey', 'United States'], ['Turkey'])).toBe(1)
  })

  it('matches case-insensitively', () => {
    expect(matchComboboxOption(['Afghanistan', 'TURKEY', 'United States'], ['turkey'])).toBe(1)
  })

  it('returns null when no match — does NOT fall back to index 0', () => {
    expect(matchComboboxOption(['Afghanistan', 'Albania', 'Algeria'], ['Turkey'])).toBeNull()
  })

  it('returns null for empty option list', () => {
    expect(matchComboboxOption([], ['Turkey'])).toBeNull()
  })

  it('tries candidates in order and returns first match', () => {
    // 'Turkey' is not in the list, 'Türkiye' is — should find it on second candidate
    expect(matchComboboxOption(['Afghanistan', 'Türkiye', 'United States'], ['Turkey', 'Türkiye'])).toBe(1)
  })

  it('matches when option text contains candidate (substring)', () => {
    expect(matchComboboxOption(['Istanbul, Türkiye', 'Ankara, Turkey', 'London, UK'], ['istanbul'])).toBe(0)
  })

  it('matches when candidate contains option text', () => {
    // Candidate is longer but option text is a substring of it
    expect(matchComboboxOption(['Turkey', 'United States'], ['Istanbul, Turkey'])).toBe(0)
  })

  it('skips empty option texts', () => {
    expect(matchComboboxOption(['', '  ', 'Turkey'], ['Turkey'])).toBe(2)
  })

  it('skips empty candidates', () => {
    expect(matchComboboxOption(['Turkey', 'Germany'], ['', 'Turkey'])).toBe(0)
  })
})

// ── Select / combobox answer-bank matching ─────────────────────────────────────
// Verifies that when an answer-bank value does NOT exactly match any option the
// caller receives null (no match), so it falls through to askChoice rather than
// silently picking the wrong value.
describe('matchFieldToAnswerBank — no silent fallback for selects', () => {
  const answerBank = {
    eeo_gender: 'Male',
    work_authorization: 'Yes',
  }

  it('returns match when answer bank key maps to label', () => {
    const result = matchFieldToAnswerBank('Gender', answerBank)
    expect(result).not.toBeNull()
    expect(result?.value).toBe('Male')
  })

  it('returns null when label matches a known key but answer bank has no value', () => {
    const emptyBank = { eeo_gender: '' }
    expect(matchFieldToAnswerBank('Gender', emptyBank)).toBeNull()
  })

  it('returns null for an unknown label — caller must ask', () => {
    // An unrecognised dropdown label should never be silently filled
    expect(matchFieldToAnswerBank('Years of experience', answerBank)).toBeNull()
  })

  it('returns null for an empty answer bank', () => {
    expect(matchFieldToAnswerBank('Work Authorization', {})).toBeNull()
  })
})

// ── Visa-sensitive question detection ─────────────────────────────────────────
describe('isVisaSensitiveQuestion', () => {
  it('detects "require sponsorship"', () => {
    expect(isVisaSensitiveQuestion('Do you require visa sponsorship?')).toBe(true)
  })

  it('detects "work authorization"', () => {
    expect(isVisaSensitiveQuestion('Work Authorization')).toBe(true)
  })

  it('detects "right to work"', () => {
    expect(isVisaSensitiveQuestion('Do you have the right to work in this country?')).toBe(true)
  })

  it('detects "authorized to work"', () => {
    expect(isVisaSensitiveQuestion('Are you authorized to work in the EU?')).toBe(true)
  })

  it('does NOT flag a plain country combobox', () => {
    expect(isVisaSensitiveQuestion('Country of current residence')).toBe(false)
  })

  it('does NOT flag name fields', () => {
    expect(isVisaSensitiveQuestion('First Name')).toBe(false)
  })

  it('does NOT flag email', () => {
    expect(isVisaSensitiveQuestion('Email Address')).toBe(false)
  })
})

// ── Type-aware matchFieldToAnswerBank ──────────────────────────────────────────
describe('matchFieldToAnswerBank — type-aware (fieldType)', () => {
  const bankWithCountry = { country: 'Turkey', visa_sponsorship_needed: 'No', work_authorization: 'Yes' }

  // The Upsun visa question must NOT get 'Turkey' from the country key via a radio group
  it('radio: visa sponsorship question does NOT get country value (Turkey)', () => {
    const result = matchFieldToAnswerBank('Do you require visa sponsorship?', bankWithCountry, 'radio')
    // Should return visa_sponsorship_needed:'No', NOT country:'Turkey'
    expect(result?.value).not.toBe('Turkey')
    // And it should actually return the correct answer-bank value
    expect(result?.key).toBe('visa_sponsorship_needed')
    expect(result?.value).toBe('No')
  })

  it('radio: country label does NOT get Turkey value (radio-unsafe key blocked)', () => {
    const result = matchFieldToAnswerBank('Country', bankWithCountry, 'radio')
    expect(result).toBeNull() // country is RADIO_UNSAFE_KEY → blocked
  })

  it('combobox: country label DOES get Turkey value', () => {
    const result = matchFieldToAnswerBank('Country of current residence', bankWithCountry, 'combobox')
    expect(result?.value).toBe('Turkey')
  })

  it('text: country label gets Turkey value', () => {
    const result = matchFieldToAnswerBank('Current country', bankWithCountry, 'text')
    expect(result?.value).toBe('Turkey')
  })

  it('radio: work authorization question gets Yes (not blocked — it is a visa-specific key)', () => {
    const result = matchFieldToAnswerBank('Are you authorized to work without sponsorship?', bankWithCountry, 'radio')
    expect(result?.key).toBe('work_authorization')
    expect(result?.value).toBe('Yes')
  })
})

// ── matchFieldToProfile visa guard ────────────────────────────────────────────
describe('matchFieldToProfile — visa guard', () => {
  const profile = {
    full_name: 'Ali Özarslan', first_name: 'Ali', last_name: 'Özarslan',
    email: 'ali@example.com', phone: '+905551234567',
    location: 'Istanbul, Türkiye',
    linkedin_url: 'https://linkedin.com/in/aliozarslan',
    github_url: 'https://github.com/aliozarslan',
    answer_bank: {},
  }

  it('does NOT return location for a visa/authorization question', () => {
    const result = matchFieldToProfile('Are you authorized to work in the EU?', profile)
    expect(result).toBeNull()
  })

  it('does NOT return location for a sponsorship question', () => {
    const result = matchFieldToProfile('Do you require visa sponsorship?', profile)
    expect(result).toBeNull()
  })

  it('DOES return location for a plain location field', () => {
    const result = matchFieldToProfile('Current Location', profile)
    expect(result).toBe('Istanbul, Türkiye')
  })

  it('DOES return email for any email field', () => {
    const result = matchFieldToProfile('Email Address', profile)
    expect(result).toBe('ali@example.com')
  })
})
