import { NextRequest, NextResponse } from 'next/server'

// Ingest only — scoring is a separate cron (cron-score, 30 min later)
// Schedule: 0 3 * * * UTC
export async function GET(req: NextRequest) {
  if (!req.headers.get('x-cron-secret') || req.headers.get('x-cron-secret') !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const res = await fetch(`${process.env.APP_URL}/api/jobs/ingest`, {
    method: 'POST',
    headers: { 'x-cron-secret': process.env.CRON_SECRET!, 'Content-Type': 'application/json' },
  })
  return NextResponse.json(await res.json())
}
