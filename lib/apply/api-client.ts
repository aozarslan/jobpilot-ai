/**
 * API client for the Apply Assistant local script.
 * Calls the live Railway app using CRON_SECRET for auth.
 */

const BASE_URL = process.env.APP_URL ?? 'http://localhost:3000'
const SECRET = process.env.CRON_SECRET ?? ''

export interface QueueJob {
  id: string
  company_name: string
  title: string
  location: string | null
  direct_apply_url: string | null
  apply_url: string | null
  source: string
  cv_variant: 'global' | 'tr'
  ai_canary: boolean | null
  canary_snippet: string | null
  fit_score: number | null
  eligible_from_turkey: string | null
  hires_emea_evidence: string | null
  draft_cover_letter: string | null
  draft_email_body: string | null
}

export interface ProfileData {
  full_name: string
  first_name: string
  last_name: string
  email: string
  phone: string
  location: string
  linkedin_url: string
  github_url: string
  answer_bank: Record<string, string>
}

export interface QueueResponse {
  jobs: QueueJob[]
  profile: ProfileData
}

export async function apiFetch(path: string, options?: RequestInit): Promise<Response> {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'x-cron-secret': SECRET,
      ...(options?.headers ?? {}),
    },
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`API ${path} → ${res.status}: ${text}`)
  }
  return res
}

export async function getQueue(): Promise<QueueResponse> {
  const res = await apiFetch('/api/apply/queue')
  return res.json() as Promise<QueueResponse>
}

export async function getCV(variant: 'global' | 'tr'): Promise<Buffer> {
  const res = await apiFetch(`/api/apply/cv?variant=${variant}`)
  const arrayBuffer = await res.arrayBuffer()
  return Buffer.from(arrayBuffer)
}

export async function markApplied(
  jobId: string,
  formData: Record<string, string>,
  screenshotFilename?: string
): Promise<void> {
  await apiFetch('/api/apply/mark-applied', {
    method: 'POST',
    body: JSON.stringify({ jobId, formData, screenshotFilename }),
  })
}

export async function saveAnswerBank(
  updates: Record<string, string>
): Promise<Record<string, string>> {
  const res = await apiFetch('/api/apply/answer-bank', {
    method: 'PATCH',
    body: JSON.stringify({ updates }),
  })
  const json = await res.json() as { ok: boolean; answer_bank: Record<string, string> }
  return json.answer_bank
}

export async function generateCustomAnswer(
  question: string,
  jobTitle?: string,
  jobCompany?: string
): Promise<string | null> {
  try {
    const res = await apiFetch('/api/applications/custom-answer', {
      method: 'POST',
      body: JSON.stringify({ question, jobTitle, jobCompany }),
      // custom-answer requires session auth — this will 401 from cron-secret only
      // We handle the error gracefully and return null
    })
    const json = await res.json() as { answer?: string; error?: string }
    return json.answer ?? null
  } catch {
    return null
  }
}

export async function translateQuestion(text: string): Promise<string> {
  try {
    const res = await apiFetch('/api/apply/translate', {
      method: 'POST',
      body: JSON.stringify({ action: 'question', text }),
    })
    const json = await res.json() as { translated?: string }
    return json.translated ?? text
  } catch {
    return text
  }
}

export async function translateAnswer(
  turkish_answer: string,
  english_question: string,
  job_title?: string,
  job_company?: string,
): Promise<{ english: string; backTranslation: string }> {
  try {
    const res = await apiFetch('/api/apply/translate', {
      method: 'POST',
      body: JSON.stringify({ action: 'answer', turkish_answer, english_question, job_title, job_company }),
    })
    const json = await res.json() as { english?: string; back_translation?: string }
    return { english: json.english ?? '', backTranslation: json.back_translation ?? '' }
  } catch {
    return { english: '', backTranslation: '' }
  }
}

export async function translateOptions(
  question: string,
  options: string[],
): Promise<{ question: string; options: string[] }> {
  try {
    const res = await apiFetch('/api/apply/translate', {
      method: 'POST',
      body: JSON.stringify({ action: 'options', question, options }),
    })
    const json = await res.json() as { question?: string; options?: string[] }
    return { question: json.question ?? question, options: json.options ?? options }
  } catch {
    return { question, options }
  }
}

export async function markJobIneligible(
  jobId: string,
  evidence: string
): Promise<void> {
  await apiFetch('/api/apply/mark-ineligible', {
    method: 'POST',
    body: JSON.stringify({ jobId, evidence }),
  })
}

export interface CreateJobResult {
  jobId: string
  title: string
  company_name: string
  fit_score: number | null
  eligible_from_turkey: string | null
  seniority_match: string | null
  reason: string | null
  matching_skills: string[]
  missing_skills: string[]
  red_flags: string[]
  ai_canary: boolean
  canary_snippet: string | null
  existing: boolean
}

export async function createJob(params: {
  url: string
  title: string
  company_name: string
  description?: string
  location?: string
}): Promise<CreateJobResult> {
  const res = await apiFetch('/api/apply/create-job', {
    method: 'POST',
    body: JSON.stringify(params),
  })
  const json = await res.json() as { ok: boolean } & CreateJobResult
  return json
}

/** Fetch just the profile (ignores the jobs list). */
export async function getProfile(): Promise<ProfileData> {
  const { profile } = await getQueue()
  return profile
}
