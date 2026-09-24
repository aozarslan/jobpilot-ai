import { db } from '@/lib/db'
import { companies } from '@/lib/db/schema'
import { eq } from 'drizzle-orm'
import { getSession } from '@/lib/auth/session'
import { NextRequest, NextResponse } from 'next/server'

// PUT /api/companies/[id]/speculative/email
// Body: { email: string, source_url: string }
// Manually set a company's speculative recruiting email.
export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession()
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id: companyId } = await params
  const { email, source_url } = await req.json()

  if (!email || !source_url) {
    return NextResponse.json({ error: 'email and source_url required' }, { status: 400 })
  }

  // Basic validation: must look like a recruiting address
  const RECRUITING_PREFIX_RE = /^(kariyer|ik|insankaynaklari|is|isveren|hr|jobs|careers|recruiting|recruitment|talent|hiring|apply|iletisim)@/i
  if (!RECRUITING_PREFIX_RE.test(email)) {
    return NextResponse.json({ error: 'Email must use a recognized recruiting prefix (e.g. kariyer@, hr@, jobs@)' }, { status: 400 })
  }

  const res = await db.update(companies)
    .set({ speculative_email: email, speculative_email_source: source_url })
    .where(eq(companies.id, companyId))
    .returning({ id: companies.id })

  if (!res[0]) return NextResponse.json({ error: 'Company not found' }, { status: 404 })

  return NextResponse.json({ ok: true })
}

// DELETE /api/companies/[id]/speculative/email — clear the email
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession()
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id: companyId } = await params

  await db.update(companies)
    .set({ speculative_email: null, speculative_email_source: null })
    .where(eq(companies.id, companyId))

  return NextResponse.json({ ok: true })
}
