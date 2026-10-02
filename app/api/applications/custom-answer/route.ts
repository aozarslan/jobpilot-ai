import { db } from '@/lib/db'
import { profile } from '@/lib/db/schema'
import { getSession } from '@/lib/auth/session'
import { NextRequest, NextResponse } from 'next/server'
import { buildProfileText } from '@/lib/claude/profile'
import { validateDraftFacts } from '@/lib/claude/draft'

// POST /api/applications/custom-answer
// Body: { question: string, jobTitle?: string, jobCompany?: string }
// Drafts a ≤120-word answer using profile facts only; same fact/banned-phrase checks as draft.
export async function POST(req: NextRequest) {
  const session = await getSession()
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({ error: 'AI disabled: add ANTHROPIC_API_KEY' }, { status: 503 })
  }

  const { question, jobTitle, jobCompany } = await req.json()
  if (!question?.trim()) return NextResponse.json({ error: 'question required' }, { status: 400 })

  const profileRows = await db.select().from(profile).limit(1)
  if (!profileRows[0]) return NextResponse.json({ error: 'No profile configured' }, { status: 400 })
  const profileText = buildProfileText(profileRows[0])

  const Anthropic = (await import('@anthropic-ai/sdk')).default
  const client = new Anthropic()

  const context = jobTitle && jobCompany ? ` for the ${jobTitle} role at ${jobCompany}` : ''

  const buildPrompt = () =>
    `You are helping a job applicant answer a form question${context}. Use ONLY facts from the candidate profile below.

Rules:
- First person, plain English, concrete details (e.g. Draft War server-authoritative design, Reply2Earn, Halkbank DB work)
- Varied sentence length — not all short, not all long
- Do NOT use: "passionate", "leverage", "I am excited to", "delve", "in today's fast-paced world", "measurable results", "owned end to end", "team player", "hardworking", "exactly the kind of", "fast-paced"
- No em-dash chains (—), no bullet-style lists inside the answer, no closing summary sentence
- 60–150 words unless the question asks for more
- Do NOT invent experience, numbers, dates, or employment-type labels not in the profile

CANDIDATE PROFILE:
${profileText}

FORM QUESTION:
${question.trim()}

Answer (no preamble, no "Here is my answer:", just the answer):`;

  let totalTokens = 0
  let lastViolation: string | null = null

  for (let attempt = 0; attempt < 3; attempt++) {
    const message = await client.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 300,
      messages: [{ role: 'user', content: buildPrompt() }],
    })
    totalTokens += message.usage.input_tokens + message.usage.output_tokens

    const answer = message.content[0].type === 'text' ? message.content[0].text.trim() : ''
    const violation = validateDraftFacts(answer, profileText)
    if (violation) { lastViolation = violation; continue }

    return NextResponse.json({ answer, tokens_used: totalTokens })
  }

  // All attempts failed validation — return best effort with warning
  return NextResponse.json({ error: `Validation failed after 3 attempts: ${lastViolation}` }, { status: 422 })
}
