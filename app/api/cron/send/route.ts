import { NextRequest, NextResponse } from 'next/server'

// Processes send queue — max 1 email per run, respects 20/day + spacing limits
// Schedule: */5 * * * * UTC
export async function GET(req: NextRequest) {
  if (!req.headers.get('x-cron-secret') || req.headers.get('x-cron-secret') !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const res = await fetch(`${process.env.APP_URL}/api/applications/send`, {
    method: 'POST',
    headers: { 'x-cron-secret': process.env.CRON_SECRET!, 'Content-Type': 'application/json' },
  })
  return NextResponse.json(await res.json())
}
