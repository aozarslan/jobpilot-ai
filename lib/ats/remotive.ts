import { detectRemoteEligible } from '@/lib/utils'

const TARGET_CATEGORIES = ['Software Development', 'Backend', 'Full-Stack', 'Data', 'Machine Learning', 'DevOps / Sysadmin']

export async function fetchRemotiveJobs() {
  const res = await fetch('https://remotive.com/api/remote-jobs?limit=100', { next: { revalidate: 0 }, signal: AbortSignal.timeout(30000) })
  if (!res.ok) throw new Error(`Remotive: HTTP ${res.status}`)
  const data = await res.json()

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (data.jobs ?? []).filter((j: any) =>
    TARGET_CATEGORIES.some(c => j.category?.includes(c))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ).map((j: any) => ({
    company_name:    j.company_name,
    title:           j.title,
    location:        j.candidate_required_location ?? 'Remote',
    remote_eligible: detectRemoteEligible(j.candidate_required_location ?? 'Remote'),
    employment_type: j.job_type ?? 'full-time',
    description:     j.description ?? '',
    apply_url:       j.url,
    external_id:     String(j.id),
    source:          'remotive',
    posted_at:       j.publication_date ?? null,
    salary_min:      j.salary ? extractSalaryMin(j.salary) : null,
    salary_max:      j.salary ? extractSalaryMax(j.salary) : null,
    salary_currency: 'USD',
  }))
}

function extractSalaryMin(salary: string): number | null {
  const nums = salary.match(/\d[\d,]*/g)?.map(n => parseInt(n.replace(',', '')))
  return nums?.[0] ?? null
}

function extractSalaryMax(salary: string): number | null {
  const nums = salary.match(/\d[\d,]*/g)?.map(n => parseInt(n.replace(',', '')))
  return nums?.[1] ?? null
}
