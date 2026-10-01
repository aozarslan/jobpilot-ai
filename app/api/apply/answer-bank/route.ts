import { db } from '@/lib/db'
import { profile } from '@/lib/db/schema'
import { eq } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { cronSecretValid } from '@/lib/auth/cron-secret'

// PATCH /api/apply/answer-bank
// Body: { updates: Record<string, string> }
// Merges updates into profile.answer_bank without overwriting unrelated keys.
export async function PATCH(req: NextRequest) {
  if (!cronSecretValid(req.headers.get('x-cron-secret'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const body = await req.json() as { updates: Record<string, string> }
  const { updates } = body
  if (!updates || typeof updates !== 'object') {
    return NextResponse.json({ error: 'updates object required' }, { status: 400 })
  }

  const profileRows = await db.select({ id: profile.id, answer_bank: profile.answer_bank }).from(profile).limit(1)
  if (!profileRows[0]) return NextResponse.json({ error: 'No profile configured' }, { status: 400 })

  const existing = (profileRows[0].answer_bank ?? {}) as Record<string, string>
  const merged = { ...existing, ...updates }

  await db.update(profile).set({ answer_bank: merged }).where(eq(profile.id, profileRows[0].id))

  return NextResponse.json({ ok: true, answer_bank: merged })
}
