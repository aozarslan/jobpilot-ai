import { NextRequest, NextResponse } from 'next/server'
import { cronSecretValid } from '@/lib/auth/cron-secret'
import { db } from '@/lib/db'
import { profile } from '@/lib/db/schema'
import { buildProfileText } from '@/lib/claude/profile'

const MODEL = 'claude-haiku-4-5-20251001'

// POST /api/apply/translate
// Auth: cron-secret header
// Actions: 'question' | 'answer' | 'options'
export async function POST(req: NextRequest) {
  if (!cronSecretValid(req.headers.get('x-cron-secret'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({ error: 'AI disabled: add ANTHROPIC_API_KEY' }, { status: 503 })
  }

  const body = await req.json()
  const { action } = body

  const Anthropic = (await import('@anthropic-ai/sdk')).default
  const client = new Anthropic()

  // ── action: 'question' ─────────────────────────────────────────────────────
  if (action === 'question') {
    const { text } = body as { text: string }
    if (!text?.trim()) return NextResponse.json({ error: 'text required' }, { status: 400 })

    const message = await client.messages.create({
      model: MODEL,
      max_tokens: 200,
      messages: [{
        role: 'user',
        content: `Translate the following English job application form question to Turkish. Return ONLY the translation, no explanation.\n\n${text.trim()}`,
      }],
    })

    const translated = message.content[0].type === 'text' ? message.content[0].text.trim() : text
    return NextResponse.json({ translated })
  }

  // ── action: 'answer' ───────────────────────────────────────────────────────
  if (action === 'answer') {
    const { turkish_answer, english_question, job_title, job_company } = body as {
      turkish_answer: string
      english_question: string
      job_title?: string
      job_company?: string
    }
    if (!turkish_answer?.trim() || !english_question?.trim()) {
      return NextResponse.json({ error: 'turkish_answer and english_question required' }, { status: 400 })
    }

    const profileRows = await db.select().from(profile).limit(1)
    if (!profileRows[0]) return NextResponse.json({ error: 'No profile configured' }, { status: 400 })
    const profileText = buildProfileText(profileRows[0])

    const context = job_title && job_company ? ` for the ${job_title} role at ${job_company}` : ''

    const englishPrompt = `You are helping a job applicant answer a form question${context}. The applicant has provided their intent in Turkish. Write a polished English answer using ONLY facts from the candidate profile below.

Rules:
- First person, plain English, concrete details (e.g. Draft War server-authoritative design, Reply2Earn, Halkbank DB work)
- Varied sentence length — not all short, not all long
- Do NOT use: "passionate", "leverage", "I am excited to", "delve", "in today's fast-paced world", "measurable results", "owned end to end", "team player", "hardworking", "exactly the kind of", "fast-paced"
- No em-dash chains (—), no bullet-style lists inside the answer, no closing summary sentence
- 60–150 words unless the question asks for more
- Do NOT invent experience, numbers, dates, or employment-type labels not in the profile

CANDIDATE PROFILE:
${profileText}

FORM QUESTION (English):
${english_question.trim()}

APPLICANT INTENT (Turkish):
${turkish_answer.trim()}

Answer (no preamble, no "Here is my answer:", just the answer):`

    const engMsg = await client.messages.create({
      model: MODEL,
      max_tokens: 400,
      messages: [{ role: 'user', content: englishPrompt }],
    })
    const english = engMsg.content[0].type === 'text' ? engMsg.content[0].text.trim() : ''

    if (!english) {
      return NextResponse.json({ english: '', back_translation: '' })
    }

    // Back-translate to Turkish
    const backMsg = await client.messages.create({
      model: MODEL,
      max_tokens: 400,
      messages: [{
        role: 'user',
        content: `Translate the following English job application answer to Turkish. Return ONLY the translation, no explanation.\n\n${english}`,
      }],
    })
    const back_translation = backMsg.content[0].type === 'text' ? backMsg.content[0].text.trim() : ''

    return NextResponse.json({ english, back_translation })
  }

  // ── action: 'options' ──────────────────────────────────────────────────────
  if (action === 'options') {
    const { question, options } = body as { question: string; options: string[] }
    if (!question?.trim() || !Array.isArray(options)) {
      return NextResponse.json({ error: 'question and options required' }, { status: 400 })
    }

    const payload = JSON.stringify({ question, options })
    const message = await client.messages.create({
      model: MODEL,
      max_tokens: 600,
      messages: [{
        role: 'user',
        content: `Translate the following JSON object containing a job application form question and its options to Turkish. Return ONLY valid JSON in the same format, no explanation.\n\nInput:\n${payload}`,
      }],
    })

    const raw = message.content[0].type === 'text' ? message.content[0].text.trim() : ''
    try {
      // Strip markdown code fences if present
      const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
      const parsed = JSON.parse(cleaned) as { question: string; options: string[] }
      return NextResponse.json({ question: parsed.question ?? question, options: parsed.options ?? options })
    } catch {
      return NextResponse.json({ question, options })
    }
  }

  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}
