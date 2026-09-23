import { NextRequest, NextResponse } from 'next/server'

// Scores pre-filter-passing 'new' jobs — runs 30 min after cron-ingest
// Schedule: 30 3 * * * UTC
export async function GET(req: NextRequest) {
  if (!req.headers.get('x-cron-secret') || req.headers.get('x-cron-secret') !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const res = await fetch(`${process.env.APP_URL}/api/jobs/score`, {
    method: 'POST',
    headers: { 'x-cron-secret': process.env.CRON_SECRET!, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  return NextResponse.json(await res.json())
}
