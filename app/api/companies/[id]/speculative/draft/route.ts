import { db } from '@/lib/db'
import { applications, companies, profile, logs } from '@/lib/db/schema'
import { eq, and } from 'drizzle-orm'
import { getSession } from '@/lib/auth/session'
import { NextRequest, NextResponse } from 'next/server'
import { draftSpeculative } from '@/lib/claude/speculative'
import { buildProfileText } from '@/lib/claude/profile'

// POST /api/companies/[id]/speculative/draft
// Generates a speculative application for a company that has a published recruiting email.
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession()
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id: companyId } = await params

  // Load company
  const companyRows = await db
    .select()
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1)
  if (!companyRows[0]) return NextResponse.json({ error: 'Company not found' }, { status: 404 })
  const company = companyRows[0]

  if (!company.speculative_email) {
    return NextResponse.json({ error: 'No recruiting email set for this company' }, { status: 400 })
  }

  // Check for existing speculative draft (don't re-draft if one already exists)
  const existing = await db
    .select({ id: applications.id, status: applications.status })
    .from(applications)
    .where(and(
      eq(applications.company_id, companyId),
      eq(applications.source, 'speculative'),
    ))
    .limit(1)

  if (existing[0] && ['draft', 'review_manually', 'approved'].includes(existing[0].status ?? '')) {
    return NextResponse.json({ error: 'A speculative draft already exists for this company', applicationId: existing[0].id }, { status: 409 })
  }

  // Load profile
  const profileRows = await db.select().from(profile).limit(1)
  if (!profileRows[0]) return NextResponse.json({ error: 'No profile' }, { status: 400 })
  const profileText = buildProfileText(profileRows[0])

  // Fetch a brief company summary from their website
  const companySummary = await fetchCompanySummary(company.domain ?? null, company.careers_url ?? null)

  // Generate draft
  let draft
  try {
    draft = await draftSpeculative(profileText, {
      name: company.name,
      is_turkish: company.is_turkish ?? false,
      notes: company.notes,
    }, companySummary)
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }

  const cvVariant = company.is_turkish ? 'tr' : 'global'

  const inserted = await db.insert(applications).values({
    source:             'speculative',
    company_id:         companyId,
    email_body:         draft.email_body,
    cv_highlights:      draft.cv_highlights,
    cv_variant:         cvVariant,
    apply_email:        company.speculative_email,
    apply_email_source: 'speculative',
    status:             'draft',
  }).returning({ id: applications.id })

  await db.insert(logs).values({
    event_type: 'draft', source: 'claude', status: 'success',
    message: `Speculative draft for ${company.name}`,
    tokens_used: draft.tokens_used,
  })

  return NextResponse.json({
    ok: true,
    applicationId: inserted[0].id,
    email_body: draft.email_body,
    cv_highlights: draft.cv_highlights,
    cv_variant: cvVariant,
    tokens: draft.tokens_used,
  })
}

/** Fetch a brief summary of the company from their homepage. */
async function fetchCompanySummary(domain: string | null, careersUrl: string | null): Promise<string> {
  const urls: string[] = []
  if (domain) urls.push(`https://${domain}`)
  if (careersUrl) urls.push(careersUrl)

  for (const url of urls) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5000)
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; JobPilot/1.0)' },
      })
      clearTimeout(timer)
      if (!res.ok) continue
      const html = await res.text()

      // Extract meta description
      const metaDesc = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']{20,300})["']/i)
        ?? html.match(/<meta[^>]+content=["']([^"']{20,300})["'][^>]+name=["']description["']/i)
      if (metaDesc?.[1]) return metaDesc[1].trim()

      // Extract og:description
      const ogDesc = html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']{20,300})["']/i)
        ?? html.match(/<meta[^>]+content=["']([^"']{20,300})["'][^>]+property=["']og:description["']/i)
      if (ogDesc?.[1]) return ogDesc[1].trim()

      // Extract title
      const titleMatch = html.match(/<title>([^<]{5,100})<\/title>/i)
      if (titleMatch?.[1]) return titleMatch[1].trim()
    } catch {
      clearTimeout(timer)
      // Continue to next URL
    }
  }
  return ''
}
