import { classifyRemoteEligibility } from '@/lib/jobs/classify'
import { stripHtml } from '@/lib/utils'

interface RecruiteOffer {
  id: number
  title: string
  location?: string
  remote?: boolean
  remote_available?: boolean
  description?: string
  careers_apply_url?: string
  apply_url?: string
  published_at?: string
  employment_type_name?: string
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

export async function fetchRecruiteeJobs(companyName: string, recruiteeSlug: string): Promise<NormalizedJob[]> {
  const url = `https://${recruiteeSlug}.recruitee.com/api/offers/`
  const res = await fetch(url, { next: { revalidate: 0 }, signal: AbortSignal.timeout(15000) })

  if (!res.ok) {
    if (res.status === 404 || res.status === 403) return []
    throw new Error(`Recruitee ${recruiteeSlug}: HTTP ${res.status}`)
  }

  const data = await res.json()
  const offers: RecruiteOffer[] = data.offers ?? []

  return offers.map(j => {
    const isRemote = j.remote === true || j.remote_available === true
    const locationStr = isRemote
      ? (j.location ? `${j.location} (Remote)` : 'Remote')
      : (j.location ?? '')

    return {
      company_name:    companyName,
      title:           j.title,
      location:        locationStr,
      remote_eligible: isRemote ? true : classifyRemoteEligibility(locationStr || null, 'recruitee'),
      employment_type: j.employment_type_name ?? 'full-time',
      description:     stripHtml(j.description ?? ''),
      apply_url:       j.careers_apply_url ?? j.apply_url ?? `https://${recruiteeSlug}.recruitee.com/o/${j.id}`,
      external_id:     String(j.id),
      source:          'recruitee',
      posted_at:       j.published_at ?? null,
    }
  })
}
