import { db } from '@/lib/db'
import { profile } from '@/lib/db/schema'
import { getSession } from '@/lib/auth/session'
import { NextRequest, NextResponse } from 'next/server'
import { buildProfileText } from '@/lib/claude/profile'

// POST /api/applications/custom-answer
// Body: { question: string, jobTitle?: string, jobCompany?: string }
// Drafts a ≤120-word answer to a custom application form question using profile facts only.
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

  const message = await client.messages.create({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 300,
    messages: [{
      role: 'user',
      content: `You are helping a job applicant answer a form question${context}. Use ONLY facts from the candidate profile below. Do NOT invent experience, numbers, dates, or any claim not in the profile. Write in first person, professional but natural tone. Maximum 120 words — be concise.

CANDIDATE PROFILE:
${profileText}

FORM QUESTION:
${question.trim()}

Answer (max 120 words, no preamble):`,
    }],
  })

  const raw = message.content[0].type === 'text' ? message.content[0].text.trim() : ''
  const tokens_used = message.usage.input_tokens + message.usage.output_tokens

  return NextResponse.json({ answer: raw, tokens_used })
}
