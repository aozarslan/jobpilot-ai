import { detectRemoteEligible } from '@/lib/utils'

// We Work Remotely RSS → JSON via a public RSS-to-JSON service
const WWR_FEEDS = [
  'https://weworkremotely.com/categories/remote-back-end-programming-jobs.rss',
  'https://weworkremotely.com/categories/remote-full-stack-programming-jobs.rss',
  'https://weworkremotely.com/categories/remote-devops-sysadmin-jobs.rss',
]

interface WWRItem {
  title: string
  link: string
  pubDate: string
  description: string
  region: string
  company: string
}

async function parseFeed(url: string): Promise<WWRItem[]> {
  const res = await fetch(url, { next: { revalidate: 0 }, signal: AbortSignal.timeout(30000) })
  if (!res.ok) return []
  const text = await res.text()

  const items: WWRItem[] = []
  const itemRegex = /<item>([\s\S]*?)<\/item>/g
  let match
  while ((match = itemRegex.exec(text)) !== null) {
    const block = match[1]
    const get = (tag: string) => {
      const m = block.match(new RegExp(`<${tag}[^>]*><!\\[CDATA\\[([\\s\\S]*?)\\]\\]><\\/${tag}>|<${tag}[^>]*>([^<]*)<\\/${tag}>`))
      return m ? (m[1] ?? m[2] ?? '').trim() : ''
    }
    const title = get('title')
    const link = get('link') || get('guid')
    if (!title || title.includes('Apply for')) continue
    let company: string
    let jobTitle: string
    if (title.includes(' at ')) {
      const [first, ...rest] = title.split(' at ')
      company = first.trim()
      jobTitle = rest.join(' at ').trim()
    } else if (title.includes(': ')) {
      const colonIdx = title.indexOf(': ')
      company = title.slice(0, colonIdx).trim()
      jobTitle = title.slice(colonIdx + 2).trim()
    } else {
      company = 'Unknown'
      jobTitle = title
    }
    items.push({
      title: jobTitle || title,
      company,
      link,
      pubDate: get('pubDate'),
      description: get('description'),
      region: get('region'),
    })
  }
  return items
}

export async function fetchWWRJobs() {
  const results = await Promise.allSettled(WWR_FEEDS.map(parseFeed))
  const allItems = results.flatMap(r => r.status === 'fulfilled' ? r.value : [])

  return allItems.map((j, idx) => ({
    company_name:    j.company || 'Unknown',
    title:           j.title,
    location:        j.region || 'Remote',
    remote_eligible: detectRemoteEligible(j.region ?? 'Remote'),
    employment_type: 'full-time',
    description:     j.description,
    apply_url:       j.link,
    external_id:     `wwr-${Buffer.from(j.link).toString('base64').slice(0, 20)}`,
    source:          'wwr',
    posted_at:       j.pubDate ? new Date(j.pubDate).toISOString() : null,
  }))
}
