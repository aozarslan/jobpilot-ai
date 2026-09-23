import { NextResponse } from 'next/server'
export async function GET() {
  return NextResponse.json({ ok: true, rev: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? 'local' })
}
