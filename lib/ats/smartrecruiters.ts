import { classifyRemoteEligibility } from '@/lib/jobs/classify'
import { stripHtml } from '@/lib/utils'

interface SRPosting {
  id: string
  uuid: string
  name: string
  location?: { city?: string; region?: string; country?: string; remote?: boolean }
  applyUrl?: string
  releasedDate?: string
  ref?: string
}

interface SRDetail {
  jobAd?: { sections?: { companyDescription?: { text?: string }; jobDescription?: { text?: string }; qualifications?: { text?: string } } }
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

const DETAIL_CONCURRENCY = 5

export async function fetchSmartRecruitersJobs(companyName: string, companyId: string): Promise<NormalizedJob[]> {
  const listUrl = `https://api.smartrecruiters.com/v1/companies/${companyId}/postings?limit=100`
  const res = await fetch(listUrl, { next: { revalidate: 0 }, signal: AbortSignal.timeout(15000) })

  if (!res.ok) {
    if (res.status === 404 || res.status === 403) return []
    throw new Error(`SmartRecruiters ${companyId}: HTTP ${res.status}`)
  }

  const data = await res.json()
  const postings: SRPosting[] = (data.content ?? []).slice(0, 50)

  // Fetch details in parallel batches to respect concurrency limit
  const descriptions = new Map<string, string>()
  for (let i = 0; i < postings.length; i += DETAIL_CONCURRENCY) {
    const batch = postings.slice(i, i + DETAIL_CONCURRENCY)
    const results = await Promise.allSettled(
      batch.map(async p => {
        const detailRes = await fetch(
          `https://api.smartrecruiters.com/v1/companies/${companyId}/postings/${p.id}`,
          { next: { revalidate: 0 }, signal: AbortSignal.timeout(10000) }
        )
        if (!detailRes.ok) return { id: p.id, text: '' }
        const detail: SRDetail = await detailRes.json()
        const secs = detail.jobAd?.sections ?? {}
        const raw = [
          secs.companyDescription?.text,
          secs.jobDescription?.text,
          secs.qualifications?.text,
        ].filter(Boolean).join('\n\n')
        return { id: p.id, text: stripHtml(raw) }
      })
    )
    for (const r of results) {
      if (r.status === 'fulfilled') descriptions.set(r.value.id, r.value.text)
    }
  }

  return postings.map(p => {
    const loc = p.location
    const locationStr = [loc?.city, loc?.region, loc?.country].filter(Boolean).join(', ')
      || (loc?.remote ? 'Remote' : '')

    return {
      company_name:    companyName,
      title:           p.name,
      location:        locationStr,
      remote_eligible: loc?.remote ? true : classifyRemoteEligibility(locationStr || null, 'smartrecruiters'),
      employment_type: 'full-time',
      description:     descriptions.get(p.id) ?? '',
      apply_url:       p.applyUrl ?? `https://jobs.smartrecruiters.com/${companyId}/${p.ref ?? p.id}`,
      external_id:     p.id,
      source:          'smartrecruiters',
      posted_at:       p.releasedDate ?? null,
    }
  })
}
