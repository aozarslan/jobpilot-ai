import { detectRemoteEligible } from '@/lib/utils'

export async function fetchHimalayasJobs() {
  const res = await fetch('https://himalayas.app/jobs/api?limit=100', { next: { revalidate: 0 }, signal: AbortSignal.timeout(30000) })
  if (!res.ok) throw new Error(`Himalayas: HTTP ${res.status}`)
  const data = await res.json()

  const TARGET_ROLES = /backend|full.?stack|software engineer|data engineer|ml engineer|machine learning|devops|platform/i

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (data.jobs ?? []).filter((j: any) => TARGET_ROLES.test(j.title)).map((j: any) => ({
    company_name:    j.companyName,
    title:           j.title,
    location:        j.locationRestrictions?.join(', ') ?? 'Remote',
    remote_eligible: detectRemoteEligible(j.locationRestrictions?.join(' ') ?? 'Remote'),
    employment_type: j.jobTypes?.[0]?.toLowerCase() ?? 'full-time',
    description:     j.description ?? '',
    apply_url:       j.applicationLink ?? j.url,
    external_id:     j.slug ?? j.id,
    source:          'himalayas',
    posted_at:       j.publishedAt ?? null,
    salary_min:      j.minSalary ?? null,
    salary_max:      j.maxSalary ?? null,
    salary_currency: j.salaryCurrency ?? 'USD',
  }))
}
