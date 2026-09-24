/**
 * Speculative application draft generation.
 * Generates a company-specific email (max 120 words) for companies
 * that don't have an open position but have a published recruiting email.
 */
import { validateDraftFacts } from './draft'
import { AiDisabledError, CanaryLeakError } from './errors'

export interface SpeculativeDraftResult {
  email_body: string       // max 120 words, Turkish for TR companies
  cv_highlights: string[]  // 3-5 profile bullets relevant to this company
  tokens_used: number
}

const BANNED_PHRASES = `Do NOT use any of these phrases (they are clichéd or false):
- "I am writing to express my interest"
- "passionate about"
- "I believe I would be a great fit"
- "hardworking"
- "team player"
- "please find attached"
- "I look forward to hearing from you"
- "measurable results"
- "exactly the kind of"
- "available on request"
- "owned end to end"
- "last few years"
- "my current role at [company]" (all experience has ended)
- "currently at Gravis/Xinerji/Halkbank/Heybee/Bugg" (not currently employed there)
- Any "[Name] here" opener`

export async function draftSpeculative(
  profileText: string,
  company: {
    name: string
    is_turkish: boolean
    notes: string | null
  },
  companySummary: string
): Promise<SpeculativeDraftResult> {
  if (!process.env.ANTHROPIC_API_KEY) throw new AiDisabledError()

  const Anthropic = (await import('@anthropic-ai/sdk')).default
  const client = new Anthropic()

  const language = company.is_turkish ? 'tr' : 'en'

  const buildPrompt = () => `You are writing a speculative job application email for a software engineer.

CANDIDATE PROFILE:
${profileText}

COMPANY:
Name: ${company.name}
${companySummary ? `About: ${companySummary.slice(0, 800)}` : ''}
${company.notes ? `Notes: ${company.notes}` : ''}

${BANNED_PHRASES}

IMPORTANT FACTS — do not contradict:
- All experience entries have ended. Ali is NOT currently employed at any company.
- Gravis ended June 2026, Xinerji ended December 2025. Do not write "currently at" any past employer.
- The M.Sc. in Artificial Intelligence started in September 2026 — it has just begun.

STRICT RULES:
1. NEVER invent experience, skills, numbers, or dates not in the profile above.
2. Language: ${language === 'tr' ? 'Write entirely in Turkish' : 'Write in English'}.
3. The email must mention one specific, concrete thing about what this company builds or does.
4. Be direct and professional. No clichés. Vary the opening line.
5. Email: max 120 words. Must say ${language === 'tr' ? '"CV\'im ekte"' : '"my CV is attached"'} (or equivalent). Must include GitHub and LinkedIn URLs from the profile. Where relevant, mention one or two live project URLs (e.g. reply2earn.com, eliteistanbultr.com).
6. CV highlights: 3-5 experience bullets from the profile to emphasize for this company. Use exact phrasing from profile bullets — do not rephrase or invent.
7. Max 1 em dash (—) total across the entire output.
8. Subject: The email subject should be ${language === 'tr' ? '"Yazılım Mühendisi Başvurusu"' : '"Software Engineer — Open Application"'}.

Return ONLY valid JSON:
{
  "email_body": "...",
  "cv_highlights": ["bullet 1", "bullet 2", ...]
}`

  let totalTokens = 0
  let lastViolation: string | null = null

  for (let attempt = 0; attempt < 3; attempt++) {
    const message = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 800,
      messages: [{ role: 'user', content: buildPrompt() }],
    })
    totalTokens += message.usage.input_tokens + message.usage.output_tokens

    const rawText = message.content[0].type === 'text' ? message.content[0].text : '{}'
    const raw = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim()

    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(raw)
    } catch {
      lastViolation = `malformed JSON: ${raw.slice(0, 120)}`
      continue
    }

    const highlights = Array.isArray(parsed.cv_highlights) ? (parsed.cv_highlights as string[]).join(' ') : ''
    const draftFull = `${parsed.email_body ?? ''} ${highlights}`

    const factViolation = validateDraftFacts(draftFull, profileText)
    if (factViolation) { lastViolation = factViolation; continue }

    return {
      email_body:    String(parsed.email_body ?? ''),
      cv_highlights: Array.isArray(parsed.cv_highlights) ? (parsed.cv_highlights as string[]) : [],
      tokens_used:   totalTokens,
    }
  }

  throw new CanaryLeakError(lastViolation ?? 'unknown violation')
}
