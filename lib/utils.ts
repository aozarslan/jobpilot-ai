import { type ClassValue, clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** Detect remote eligibility from location string */
export function detectRemoteEligible(location: string, description: string = ''): boolean | null {
  const text = `${location} ${description}`.toLowerCase()
  const positive = /\b(worldwide|anywhere|remote|wfh|work from home|emea|europe|global|turkey|türkiye|international)\b/
  const negative = /\b(us.only|united states only|canada only|us citizen|us resident|must be located in)\b/
  if (negative.test(text)) return false
  if (positive.test(text)) return true
  return null
}

/** Normalize a job for dedup — lowercase trim */
export function normalizeKey(s: string): string {
  return s.toLowerCase().trim().replace(/\s+/g, ' ')
}

/** Random integer between min and max (inclusive) */
export function randInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min
}

/** Strip HTML tags and decode common entities, preserving line breaks */
export function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(p|div|li|ul|ol|tr|h[1-6])[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Format salary range */
export function formatSalary(min: number | null, max: number | null, currency = 'USD'): string {
  if (!min && !max) return ''
  const fmt = (n: number) => n >= 1000 ? `${Math.round(n / 1000)}k` : String(n)
  if (min && max) return `${currency} ${fmt(min)}–${fmt(max)}`
  if (min) return `${currency} ${fmt(min)}+`
  return `Up to ${currency} ${fmt(max!)}`
}
