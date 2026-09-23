import { db } from '@/lib/db'
import { preferences } from '@/lib/db/schema'
import { getSession } from '@/lib/auth/session'
import { NextRequest, NextResponse } from 'next/server'

export async function GET() {
  const session = await getSession()
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const data = await db.select().from(preferences).limit(1)
  return NextResponse.json({ preferences: data[0] ?? null })
}

export async function PUT(req: NextRequest) {
  const session = await getSession()
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json()
  // Never allow overwriting Gmail tokens via this endpoint
  delete body.gmail_access_token
  delete body.gmail_refresh_token
  delete body.gmail_token_expiry

  const existing = await db.select().from(preferences).limit(1)
  if (existing[0]) {
    await db.update(preferences).set({ ...body, updated_at: new Date() })
  } else {
    await db.insert(preferences).values({ ...body, updated_at: new Date() })
  }

  return NextResponse.json({ ok: true })
}
