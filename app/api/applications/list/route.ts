import { db } from '@/lib/db'
import { applications, jobs } from '@/lib/db/schema'
import { eq, desc, sql } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'

// GET /api/applications/list
// Returns all applications for the applied history page
export async function GET(req: NextRequest) {
  const session = await getSession()
  if (!session?.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const rows = await db
    .select({
      id: applications.id,
      job_id: applications.job_id,
      company_name: sql<string>`COALESCE(j.company_name, 'Unknown')`,
      title: sql<string>`COALESCE(j.title, 'Unknown')`,
      status: applications.status,
      created_at: applications.created_at,
      sent_at: applications.sent_at,
      source: applications.source,
    })
    .from(applications)
    .leftJoin(jobs, eq(applications.job_id, jobs.id))
    .where(sql`${applications.source} != 'test-source' OR ${applications.source} IS NULL`)
    .orderBy(desc(applications.created_at))
    .limit(200)

  return NextResponse.json({ applications: rows })
}
