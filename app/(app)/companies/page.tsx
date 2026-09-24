import { db } from '@/lib/db'
import { companies, applications } from '@/lib/db/schema'
import { eq, asc, sql, and } from 'drizzle-orm'
import CompanyRow from './company-row'

export const revalidate = 0

export default async function CompaniesPage() {
  const rows = await db
    .select({
      id:                       companies.id,
      name:                     companies.name,
      domain:                   companies.domain,
      careers_url:              companies.careers_url,
      country:                  companies.country,
      is_turkish:               companies.is_turkish,
      last_checked_at:          companies.last_checked_at,
      speculative_email:        companies.speculative_email,
      speculative_email_source: companies.speculative_email_source,
      speculative_email_kvkk:   companies.speculative_email_kvkk,
      speculative_last_sent_at: companies.speculative_last_sent_at,
    })
    .from(companies)
    .where(eq(companies.ats_type, 'manual'))
    .orderBy(
      sql`${companies.last_checked_at} ASC NULLS FIRST`,
      asc(companies.name)
    )

  // Load existing speculative applications for these companies
  const companyIds = rows.map(r => r.id)
  const specApps = companyIds.length
    ? await db
        .select({
          company_id: applications.company_id,
          id: applications.id,
          status: applications.status,
          email_body: applications.email_body,
          cv_highlights: applications.cv_highlights,
        })
        .from(applications)
        .where(and(
          eq(applications.source, 'speculative'),
          sql`${applications.company_id} = ANY(ARRAY[${sql.raw(companyIds.map(id => `'${id}'`).join(','))}]::uuid[])`,
        ))
    : []

  const specAppByCompany = new Map(specApps.map(a => [a.company_id!, a]))

  return (
    <div className="p-6">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-zinc-900">Manual Companies</h1>
          <p className="text-sm text-zinc-500 mt-0.5">{rows.length} companies — sorted by oldest check first</p>
        </div>
      </div>

      <div className="bg-white rounded-lg border border-zinc-200 overflow-hidden">
        <table className="w-full text-left">
          <thead>
            <tr className="bg-zinc-50 border-b border-zinc-200">
              <th className="px-4 py-2.5 text-xs font-medium text-zinc-500 uppercase tracking-wide">Company</th>
              <th className="px-4 py-2.5 text-xs font-medium text-zinc-500 uppercase tracking-wide">Country</th>
              <th className="px-4 py-2.5 text-xs font-medium text-zinc-500 uppercase tracking-wide">Careers URL</th>
              <th className="px-4 py-2.5 text-xs font-medium text-zinc-500 uppercase tracking-wide">Recruiting Email</th>
              <th className="px-4 py-2.5 text-xs font-medium text-zinc-500 uppercase tracking-wide">Last checked</th>
              <th className="px-4 py-2.5 text-xs font-medium text-zinc-500 uppercase tracking-wide"></th>
            </tr>
          </thead>
          <tbody>
            {rows.map(c => {
              const inferred = !c.careers_url && !!c.domain
              const careersUrl = c.careers_url ?? (c.domain ? `https://${c.domain}/careers` : null)
              const specApp = specAppByCompany.get(c.id) ?? null
              return (
                <CompanyRow
                  key={c.id}
                  id={c.id}
                  name={c.name}
                  careersUrl={careersUrl}
                  inferred={inferred}
                  country={c.country}
                  isTurkish={c.is_turkish ?? false}
                  lastCheckedAt={c.last_checked_at}
                  speculativeEmail={c.speculative_email}
                  speculativeEmailSource={c.speculative_email_source}
                  speculativeEmailKvkk={c.speculative_email_kvkk ?? false}
                  speculativeLastSentAt={c.speculative_last_sent_at}
                  speculativeApp={specApp ? { ...specApp, status: specApp.status ?? 'draft' } : null}
                />
              )
            })}
          </tbody>
        </table>
        {rows.length === 0 && (
          <div className="px-4 py-8 text-sm text-zinc-500 text-center">No manual companies.</div>
        )}
      </div>
    </div>
  )
}
