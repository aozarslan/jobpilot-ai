import { NextResponse } from 'next/server'
export async function GET() {
  return NextResponse.json({
    ok: true,
    deployment_id: process.env.RAILWAY_DEPLOYMENT_ID ?? null,
    sha: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? null,
  })
}
