import { classifyRemoteEligibility } from '@/lib/jobs/classify'
import { stripHtml } from '@/lib/utils'

interface TTJob {
  id: string
  type: string
  attributes: {
    title: string
    'human-location'?: string
    remote?: boolean
    'remote-status'?: string
    description?: string
    'employment-type'?: string
    'apply-button-url'?: string
    picture?: string
    created_at?: string
  }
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

export async function fetchTeamtailorJobs(companyName: string, slug: string): Promise<NormalizedJob[]> {
  // Teamtailor public JSON feed: {slug}.teamtailor.com/jobs.json
  const url = `https://${slug}.teamtailor.com/jobs.json`
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    next: { revalidate: 0 },
    signal: AbortSignal.timeout(15000),
  })

  if (!res.ok) {
    if (res.status === 404 || res.status === 403) return []
    throw new Error(`Teamtailor ${slug}: HTTP ${res.status}`)
  }

  const data = await res.json()
  // The JSON feed wraps jobs in { data: [...] } with JSON:API style
  const jobs: TTJob[] = Array.isArray(data?.data) ? data.data : (Array.isArray(data) ? data : [])

  return jobs.map(j => {
    const attr = j.attributes ?? {}
    const isRemote = attr.remote === true || attr['remote-status'] === 'fully_remote' || attr['remote-status'] === 'hybrid'
    const locationStr = isRemote && !attr['human-location']
      ? 'Remote'
      : (attr['human-location'] ?? '')

    return {
      company_name:    companyName,
      title:           attr.title ?? '',
      location:        locationStr,
      remote_eligible: isRemote ? true : classifyRemoteEligibility(locationStr || null, 'teamtailor'),
      employment_type: attr['employment-type'] ?? 'full-time',
      description:     stripHtml(attr.description ?? ''),
      apply_url:       attr['apply-button-url'] ?? `https://${slug}.teamtailor.com/jobs/${j.id}`,
      external_id:     String(j.id),
      source:          'teamtailor',
      posted_at:       attr.created_at ?? null,
    }
  })
}
