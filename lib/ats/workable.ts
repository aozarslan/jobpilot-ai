import { classifyRemoteEligibility } from '@/lib/jobs/classify'
import { stripHtml } from '@/lib/utils'

interface WorkableJob {
  id?: string
  shortcode?: string
  title: string
  department?: string
  location?: { city?: string; region?: string; country?: string; telecommuting?: boolean; workplace?: string }
  employment_type?: string
  description?: string
  url?: string
  created_at?: string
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

export async function fetchWorkableJobs(companyName: string, workableSlug: string): Promise<NormalizedJob[]> {
  const url = `https://apply.workable.com/api/v1/widget/accounts/${workableSlug}`
  const res = await fetch(url, { next: { revalidate: 0 }, signal: AbortSignal.timeout(15000) })

  if (!res.ok) {
    if (res.status === 404 || res.status === 403) return []
    throw new Error(`Workable ${workableSlug}: HTTP ${res.status}`)
  }

  const data = await res.json()
  const jobs: WorkableJob[] = data.jobs ?? []

  const results: NormalizedJob[] = []

  for (const j of jobs) {
    const externalId = j.shortcode ?? j.id ?? null
    if (!externalId) {
      console.warn(`Workable ${workableSlug}: skipping "${j.title}" — no stable ID`)
      continue
    }

    const loc = j.location
    const isRemote = loc?.telecommuting === true || loc?.workplace === 'remote' || loc?.workplace === 'telecommute'
    const locationStr = isRemote ? 'Remote'
      : [loc?.city, loc?.region, loc?.country].filter(Boolean).join(', ')

    results.push({
      company_name:    companyName,
      title:           j.title,
      location:        locationStr,
      remote_eligible: isRemote ? true : classifyRemoteEligibility(locationStr || null, 'workable'),
      employment_type: j.employment_type ?? 'full-time',
      description:     stripHtml(j.description ?? ''),
      apply_url:       j.url ?? `https://apply.workable.com/${workableSlug}/j/${externalId}`,
      external_id:     externalId,
      source:          'workable',
      posted_at:       j.created_at ?? null,
    })
  }

  return results
}
