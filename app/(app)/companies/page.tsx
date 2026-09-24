import { db } from '@/lib/db'
import { companies } from '@/lib/db/schema'
import { eq, asc, sql } from 'drizzle-orm'
import CompanyRow from './company-row'

export const revalidate = 0

export default async function CompaniesPage() {
  const rows = await db
    .select({
      id:             companies.id,
      name:           companies.name,
      domain:         companies.domain,
      careers_url:    companies.careers_url,
      country:        companies.country,
      is_turkish:     companies.is_turkish,
      last_checked_at: companies.last_checked_at,
    })
    .from(companies)
    .where(eq(companies.ats_type, 'manual'))
    .orderBy(
      sql`${companies.last_checked_at} ASC NULLS FIRST`,
      asc(companies.name)
    )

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
              <th className="px-4 py-2.5 text-xs font-medium text-zinc-500 uppercase tracking-wide">Last checked</th>
              <th className="px-4 py-2.5 text-xs font-medium text-zinc-500 uppercase tracking-wide"></th>
            </tr>
          </thead>
          <tbody>
            {rows.map(c => {
              const inferred = !c.careers_url && !!c.domain
              const careersUrl = c.careers_url ?? (c.domain ? `https://${c.domain}/careers` : null)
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
