import { detectRemoteEligible } from '@/lib/utils'

const TARGET_TAGS = ['backend', 'full-stack', 'fullstack', 'nodejs', 'python', 'typescript', 'golang', 'rust', 'java', 'aws', 'devops', 'machine-learning', 'data-engineer', 'api']

export async function fetchRemoteOKJobs() {
  const res = await fetch('https://remoteok.com/api', {
    headers: { 'User-Agent': 'JobPilot/1.0 (personal job search tool)' },
    next: { revalidate: 0 },
    signal: AbortSignal.timeout(30000),
  })
  if (!res.ok) throw new Error(`RemoteOK: HTTP ${res.status}`)
  const data = await res.json()

  // First element is a legal notice object — skip it
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (data as any[]).slice(1).filter((j: any) => {
    const tags: string[] = j.tags ?? []
    return TARGET_TAGS.some(t => tags.includes(t))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  }).map((j: any) => ({
    company_name:    j.company ?? 'Unknown',
    title:           j.position,
    location:        j.location ?? 'Remote',
    remote_eligible: detectRemoteEligible(j.location ?? 'Remote'),
    employment_type: 'full-time',
    description:     j.description ?? '',
    apply_url:       j.apply_url ?? j.url,
    external_id:     String(j.id),
    source:          'remoteok',
    posted_at:       j.date ?? null,
    salary_min:      j.salary_min ?? null,
    salary_max:      j.salary_max ?? null,
    salary_currency: 'USD',
  }))
}
