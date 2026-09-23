import { detectRemoteEligible } from '@/lib/utils'

interface GHJob {
  id: number
  title: string
  location: { name: string }
  updated_at: string
  absolute_url: string
  content?: string
  departments: { name: string }[]
}

interface NormalizedJob {
  company_name: string
  title: string
  location: string
  remote_eligible: boolean | null
  employment_type: string
  description: string
  apply_url: string
  external_id: string
  source: string
  posted_at: string | null
}

export async function fetchGreenhouseJobs(companyName: string, boardToken: string): Promise<NormalizedJob[]> {
  const url = `https://boards-api.greenhouse.io/v1/boards/${boardToken}/jobs?content=true`
  const res = await fetch(url, { next: { revalidate: 0 }, signal: AbortSignal.timeout(15000) })

  if (!res.ok) {
    if (res.status === 404) return [] // company not on Greenhouse / token invalid
    throw new Error(`Greenhouse ${boardToken}: HTTP ${res.status}`)
  }

  const data = await res.json()
  const jobs: GHJob[] = data.jobs ?? []

  return jobs.map(j => ({
    company_name:    companyName,
    title:           j.title,
    location:        j.location?.name ?? '',
    remote_eligible: detectRemoteEligible(j.location?.name ?? '', j.content ?? ''),
    employment_type: 'full-time',
    description:     j.content ?? '',
    apply_url:       j.absolute_url,
    external_id:     String(j.id),
    source:          'greenhouse',
    posted_at:       j.updated_at ?? null,
  }))
}
