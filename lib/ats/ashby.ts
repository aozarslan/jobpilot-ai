import { detectRemoteEligible } from '@/lib/utils'

interface AshbyJob {
  id: string
  title: string
  locationName: string
  employmentType: string
  descriptionHtml: string
  descriptionPlain?: string
  jobUrl: string
  publishedAt: string
  isRemote: boolean
}

export async function fetchAshbyJobs(companyName: string, boardToken: string) {
  // Ashby public job board API
  const url = `https://api.ashbyhq.com/posting-api/job-board/${boardToken}`
  const res = await fetch(url, { next: { revalidate: 0 }, signal: AbortSignal.timeout(15000) })

  if (!res.ok) {
    if (res.status === 404) return []
    throw new Error(`Ashby ${boardToken}: HTTP ${res.status}`)
  }

  const data = await res.json()
  const jobs: AshbyJob[] = data.jobs ?? []

  return jobs.map(j => ({
    company_name:    companyName,
    title:           j.title,
    location:        j.locationName ?? (j.isRemote ? 'Remote' : ''),
    remote_eligible: j.isRemote ?? detectRemoteEligible(j.locationName ?? ''),
    employment_type: j.employmentType?.toLowerCase() ?? 'full-time',
    description:     j.descriptionPlain ?? j.descriptionHtml ?? '',
    apply_url:       j.jobUrl,
    external_id:     j.id,
    source:          'ashby',
    posted_at:       j.publishedAt ?? null,
  }))
}
