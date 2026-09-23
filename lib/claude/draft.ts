export interface DraftResult {
  cover_letter: string    // ≤250 words
  email_body: string      // ≤120 words
  cv_highlights: string[] // bullet points to emphasize
  apply_email: string | null
  language: 'en' | 'tr'
  tokens_used: number
}

export class AiDisabledError extends Error {
  constructor() { super('AI disabled: ANTHROPIC_API_KEY not set') }
}

export async function draftApplication(
  profileText: string,
  job: {
    title: string
    company_name: string
    location: string
    description: string
    apply_url: string | null
  }
): Promise<DraftResult> {
  if (!process.env.ANTHROPIC_API_KEY) throw new AiDisabledError()

  const Anthropic = (await import('@anthropic-ai/sdk')).default
  const client = new Anthropic()

  // Strip likely tracking tokens from description (e.g. base64 strings embedded by job boards)
  const cleanDescription = job.description
    .replace(/\b[A-Za-z0-9+/]{20,}={0,2}\b/g, '')  // base64-ish tokens ≥20 chars
    .replace(/\s{2,}/g, ' ')
    .trim()

  // Detect language: Turkish if description is mostly Turkish
  const trPattern = /\b(ve|bir|ile|için|olan|bu|da|de|bu|olarak|ancak|veya|ise|gibi)\b/gi
  const trMatches = (cleanDescription.match(trPattern) ?? []).length
  const language: 'en' | 'tr' = trMatches > 15 ? 'tr' : 'en'

  const bannedPhrases = `Do NOT use any of these clichéd phrases:
- "I am writing to express my interest"
- "passionate about"
- "dynamic team"
- "I believe I would be a great fit"
- "hardworking"
- "team player"
- "please find attached"
- "I look forward to hearing from you"
- Any hollow opener or closer`

  const prompt = `You are writing a job application for a software engineer.

CANDIDATE PROFILE:
${profileText}

JOB:
Company: ${job.company_name}
Title: ${job.title}
Location: ${job.location}
Description:
${cleanDescription.slice(0, 5000)}

${bannedPhrases}

RULES:
1. NEVER invent experience, skills, numbers, or dates not in the profile above.
2. If a requirement isn't met, don't claim it.
3. Language: ${language === 'tr' ? 'Write in Turkish' : 'Write in English'}.
4. Reference one specific, concrete thing about the company or product.
5. Be direct and specific. No clichés.
6. Cover letter: max 250 words, 3 paragraphs.
7. Email: max 120 words, professional but direct.
8. CV highlights: which 3-5 experience bullets to emphasize for this role.

Return ONLY valid JSON:
{
  "cover_letter": "...",
  "email_body": "...",
  "cv_highlights": ["bullet 1", "bullet 2", ...],
  "apply_email": null
}`

  const message = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 1500,
    messages: [{ role: 'user', content: prompt }],
  })

  const rawText = message.content[0].type === 'text' ? message.content[0].text : '{}'
  // Strip markdown code fences if present (e.g. ```json ... ```)
  const raw = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim()
  const parsed = JSON.parse(raw)

  return {
    ...parsed,
    language,
    tokens_used: message.usage.input_tokens + message.usage.output_tokens,
  }
}
