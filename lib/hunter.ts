// Hunter.io domain search — finds publicly published email addresses for a domain
// Only returns addresses actually published on the web, never guesses personal emails.

interface HunterEmail {
  value: string
  type: string
  confidence: number
  first_name?: string
  last_name?: string
  position?: string
}

export async function findRecruitingEmail(domain: string): Promise<{ email: string; source: 'hunter' } | null> {
  const apiKey = process.env.HUNTER_API_KEY
  if (!apiKey) return null

  try {
    const url = `https://api.hunter.io/v2/domain-search?domain=${encodeURIComponent(domain)}&type=personal&api_key=${apiKey}&limit=10`
    const res = await fetch(url)
    if (!res.ok) return null

    const data = await res.json()
    const emails: HunterEmail[] = data.data?.emails ?? []

    // Prefer HR/recruiting roles, fall back to generic
    const recruiting = emails.find(e =>
      /recruit|talent|hr|career|hiring|people/i.test(e.position ?? '') ||
      /recruit|talent|hr|career|hiring|jobs/i.test(e.value)
    )

    const target = recruiting ?? emails.sort((a, b) => b.confidence - a.confidence)[0]
    if (!target) return null

    return { email: target.value, source: 'hunter' }
  } catch {
    return null
  }
}
