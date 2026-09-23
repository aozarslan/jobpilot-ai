export interface ScoreResult {
  fit_score: number               // 0–100
  eligible_from_turkey: 'yes' | 'no' | 'unclear'
  seniority_match: 'junior' | 'mid' | 'senior' | 'mismatch' | 'unclear'
  matching_skills: string[]
  missing_skills: string[]
  red_flags: string[]
  reason: string                  // single sentence
  tokens_used: number
}

export class AiDisabledError extends Error {
  constructor() { super('AI disabled: ANTHROPIC_API_KEY not set') }
}

export async function scoreJob(
  profileText: string,
  job: { title: string; company_name: string; location: string; description: string }
): Promise<ScoreResult> {
  if (!process.env.ANTHROPIC_API_KEY) throw new AiDisabledError()

  const Anthropic = (await import('@anthropic-ai/sdk')).default
  const client = new Anthropic()

  const prompt = `You are a senior technical recruiter evaluating job fit.

CANDIDATE PROFILE:
${profileText}

JOB:
Company: ${job.company_name}
Title: ${job.title}
Location: ${job.location}
Description:
${job.description.slice(0, 4000)}

Evaluate this job for the candidate and return ONLY valid JSON with these exact fields:
{
  "fit_score": <integer 0-100>,
  "eligible_from_turkey": "<yes|no|unclear>",
  "seniority_match": "<junior|mid|senior|mismatch|unclear>",
  "matching_skills": ["<skill>", ...],
  "missing_skills": ["<skill>", ...],
  "red_flags": ["<flag>", ...],
  "reason": "<one concise sentence explaining the score>"
}

Scoring rules:
- fit_score reflects skill match, role clarity, seniority match, and eligibility combined
- eligible_from_turkey: "yes" if location says Remote/EMEA/Worldwide/Turkey/Europe; "no" if US-only/requires relocation to specific country; "unclear" otherwise
- seniority_match: compare years of experience and role requirements
- red_flags: things like "requires 8+ years", "US work authorization required", "in-office required in [city]"
- Return ONLY the JSON, no markdown, no explanation`

  const message = await client.messages.create({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 600,
    messages: [{ role: 'user', content: prompt }],
  })

  const rawText = message.content[0].type === 'text' ? message.content[0].text : '{}'
  // Strip markdown code fences if present (e.g. ```json ... ```)
  const raw = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim()
  const parsed = JSON.parse(raw)

  return {
    ...parsed,
    tokens_used: message.usage.input_tokens + message.usage.output_tokens,
  }
}
