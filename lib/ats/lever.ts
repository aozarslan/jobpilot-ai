import { detectRemoteEligible } from '@/lib/utils'

interface LeverPosting {
  id: string
  text: string
  categories: { location?: string; commitment?: string; team?: string }
  description: string
  descriptionPlain: string
  hostedUrl: string
  createdAt: number
}

export async function fetchLeverJobs(companyName: string, boardToken: string) {
  const url = `https://api.lever.co/v0/postings/${boardToken}?mode=json`
  const res = await fetch(url, { next: { revalidate: 0 }, signal: AbortSignal.timeout(15000) })

  if (!res.ok) {
    if (res.status === 404) return []
    throw new Error(`Lever ${boardToken}: HTTP ${res.status}`)
  }

  const jobs: LeverPosting[] = await res.json()

  return jobs.map(j => ({
    company_name:    companyName,
    title:           j.text,
    location:        j.categories?.location ?? '',
    remote_eligible: detectRemoteEligible(j.categories?.location ?? '', j.descriptionPlain ?? ''),
    employment_type: j.categories?.commitment?.toLowerCase() ?? 'full-time',
    description:     j.descriptionPlain ?? j.description ?? '',
    apply_url:       j.hostedUrl,
    external_id:     j.id,
    source:          'lever',
    posted_at:       j.createdAt ? new Date(j.createdAt).toISOString() : null,
  }))
}
