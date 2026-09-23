import { db } from '@/lib/db'
import { profile, logs } from '@/lib/db/schema'
import { getSession } from '@/lib/auth/session'
import { NextRequest, NextResponse } from 'next/server'
import Anthropic from '@anthropic-ai/sdk'

const client = new Anthropic()

// GET /api/profile — fetch current user's profile (single-user: first row)
export async function GET() {
  const session = await getSession()
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const data = await db.select().from(profile).limit(1)
  return NextResponse.json({ profile: data[0] ?? null })
}

// PUT /api/profile — upsert profile fields
export async function PUT(req: NextRequest) {
  const session = await getSession()
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json()

  // Check if a profile row exists
  const existing = await db.select().from(profile).limit(1)
  if (existing[0]) {
    await db.update(profile).set({ ...body, updated_at: new Date() })
  } else {
    await db.insert(profile).values({ ...body, updated_at: new Date() })
  }

  return NextResponse.json({ ok: true })
}

// POST /api/profile — parse CV text with Claude into structured JSON
export async function POST(req: NextRequest) {
  const session = await getSession()
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { rawText } = await req.json()
  if (!rawText) return NextResponse.json({ error: 'rawText required' }, { status: 400 })

  const systemPrompt = `You are a CV parser. Extract structured data from the CV text and return ONLY valid JSON with these exact fields:
{
  "full_name": string,
  "title": string,
  "email": string,
  "phone": string,
  "location": string,
  "linkedin_url": string,
  "github_url": string,
  "summary": string,
  "skills": {
    "languages": string[],
    "backend": string[],
    "frontend": string[],
    "ai_ml": string[],
    "databases": string[],
    "devops": string[]
  },
  "experience": [
    {
      "company": string,
      "role": string,
      "start": string,
      "end": string | null,
      "location": string,
      "remote": boolean,
      "bullets": string[]
    }
  ],
  "projects": [
    {
      "name": string,
      "tech": string[],
      "description": string,
      "url": string | null
    }
  ],
  "education": [
    {
      "institution": string,
      "degree": string,
      "field": string,
      "start": string,
      "end": string | null,
      "courses": string[]
    }
  ],
  "languages": [
    { "language": string, "level": string }
  ],
  "certifications": [
    { "name": string, "issuer": string, "year": number | null }
  ]
}

Rules:
- Do NOT invent any information not present in the CV.
- If a field is not found, use null or empty array.
- Return ONLY the JSON object, no markdown, no explanation.`

  const message = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 2000,
    messages: [
      {
        role: 'user',
        content: `Parse this CV into the requested JSON format:\n\n${rawText}`,
      },
    ],
    system: systemPrompt,
  })

  const raw = message.content[0].type === 'text' ? message.content[0].text : ''
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(raw)
  } catch {
    return NextResponse.json({ error: 'Claude returned invalid JSON', raw }, { status: 500 })
  }

  const tokensUsed = message.usage.input_tokens + message.usage.output_tokens

  // Upsert into DB
  const existing = await db.select().from(profile).limit(1)
  if (existing[0]) {
    await db.update(profile).set({ ...parsed, raw_cv_text: rawText, updated_at: new Date() })
  } else {
    await db.insert(profile).values({ ...parsed, raw_cv_text: rawText, updated_at: new Date() } as typeof profile.$inferInsert)
  }

  // Log token usage
  await db.insert(logs).values({
    event_type: 'cv_parse',
    source: 'claude',
    status: 'success',
    message: `Parsed CV for ${parsed.full_name}`,
    tokens_used: tokensUsed,
  })

  return NextResponse.json({ profile: parsed, tokensUsed })
}
