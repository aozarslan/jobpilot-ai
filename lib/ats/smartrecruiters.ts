import { classifyRemoteEligibility } from '@/lib/jobs/classify'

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

export async function fetchSmartRecruitersJobs(companyName: string, companyId: string): Promise<NormalizedJob[]> {
  const listUrl = `https://api.smartrecruiters.com/v1/companies/${companyId}/postings?limit=100`
  const res = await fetch(listUrl, { next: { revalidate: 0 }, signal: AbortSignal.timeout(15000) })

  if (!res.ok) {
    if (res.status === 404 || res.status === 403) return []
    throw new Error(`SmartRecruiters ${companyId}: HTTP ${res.status}`)
  }

  const data = await res.json()
  const postings: SRPosting[] = data.content ?? []

  const results: NormalizedJob[] = []

  for (const p of postings.slice(0, 50)) {  // cap at 50 to avoid too many detail calls
    // Fetch job detail for description
    let description = ''
    try {
      const detailRes = await fetch(
        `https://api.smartrecruiters.com/v1/companies/${companyId}/postings/${p.id}`,
        { next: { revalidate: 0 }, signal: AbortSignal.timeout(10000) }
      )
      if (detailRes.ok) {
        const detail: SRDetail = await detailRes.json()
        const secs = detail.jobAd?.sections ?? {}
        description = [
          secs.companyDescription?.text,
          secs.jobDescription?.text,
          secs.qualifications?.text,
        ].filter(Boolean).join('\n\n')
      }
    } catch {
      // Skip description if detail fails
    }

    const loc = p.location
    const locationStr = [loc?.city, loc?.region, loc?.country].filter(Boolean).join(', ')
      || (loc?.remote ? 'Remote' : '')

    results.push({
      company_name:    companyName,
      title:           p.name,
      location:        locationStr,
      remote_eligible: loc?.remote ? true : classifyRemoteEligibility(locationStr || null, 'smartrecruiters'),
      employment_type: 'full-time',
      description,
      apply_url:       p.applyUrl ?? `https://jobs.smartrecruiters.com/${companyId}/${p.uuid}`,
      external_id:     p.id,
      source:          'smartrecruiters',
      posted_at:       p.releasedDate ?? null,
    })
  }

  return results
}
