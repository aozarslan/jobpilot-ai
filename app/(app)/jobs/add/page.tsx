'use client'

import { useState, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'

type Step = 'form' | 'needs_paste' | 'done'

// Heuristic extractor for LinkedIn and Kariyer.net copy-paste formats.
// Returns partial fields; caller keeps whatever the user already typed.
function extractFromPastedText(text: string): { title?: string; company?: string; location?: string } {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean)
  if (lines.length < 2) return {}

  // LinkedIn format:
  //   Line 0: "Job title"
  //   Line 1: "Company · City, Country · Remote" or "Company · City, Country"
  const linkedInSep = lines[1]?.includes('·')
  if (linkedInSep) {
    const parts = lines[1].split('·').map(p => p.trim()).filter(Boolean)
    return {
      title: lines[0],
      company: parts[0] ?? undefined,
      location: parts[1] ?? undefined,
    }
  }

  // Kariyer.net format (TR):
  //   Line 0: "Job Title - Company" or "Job Title | Company"
  //   Line 1: "City" or "City, TR"
  const titleCompanySep = lines[0]?.match(/^(.+?)\s*[-|]\s*(.+)$/)
  if (titleCompanySep) {
    return {
      title: titleCompanySep[1].trim(),
      company: titleCompanySep[2].trim(),
      location: lines[1],
    }
  }

  // Fallback: first line is title, try to find company from "at Company" pattern
  const atMatch = lines[0]?.match(/^(.+?)\s+at\s+(.+)$/i)
  if (atMatch) {
    return { title: atMatch[1].trim(), company: atMatch[2].trim() }
  }

  // Last resort: first line is title
  return { title: lines[0] }
}

export default function AddJobPage() {
  const router = useRouter()
  const [step, setStep] = useState<Step>('form')
  const [url, setUrl] = useState('')
  const [jobText, setJobText] = useState('')
  const [company, setCompany] = useState('')
  const [location, setLocation] = useState('')
  const [title, setTitle] = useState('')
  const [pasteReason, setPasteReason] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [extracted, setExtracted] = useState(false)
  const [result, setResult] = useState<null | {
    jobId: string; title: string; fit_score: number | null
    ai_canary: boolean; canary_snippet: string | null; eligible_from_turkey: string | null
  }>(null)
  const extractedRef = useRef(false)

  function handleTextChange(text: string) {
    setJobText(text)
    // Auto-extract fields on first paste of substantial text (>100 chars)
    if (!extractedRef.current && text.length > 100) {
      const fields = extractFromPastedText(text)
      if (fields.title   && !title)   setTitle(fields.title)
      if (fields.company && !company) setCompany(fields.company)
      if (fields.location && !location) setLocation(fields.location)
      if (fields.title || fields.company) {
        extractedRef.current = true
        setExtracted(true)
      }
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      const res = await fetch('/api/jobs/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url || undefined, text: jobText || undefined, company_name: company, location, title: title || undefined }),
      })
      const data = await res.json()
      if (!res.ok) { setError(data.error ?? 'Failed'); return }
      if (data.needs_paste) {
        setPasteReason(data.reason)
        setStep('needs_paste')
        return
      }
      setResult(data)
      setStep('done')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }

  if (step === 'done' && result) {
    const scoreColor = result.fit_score !== null
      ? result.fit_score >= 80 ? 'text-emerald-600' : result.fit_score >= 65 ? 'text-amber-600' : 'text-red-500'
      : 'text-zinc-400'
    return (
      <div className="max-w-xl mx-auto py-8 px-6 space-y-4">
        <h1 className="text-xl font-bold">Job added</h1>
        <div className="rounded-lg border border-zinc-200 bg-white p-4 space-y-2 text-sm">
          <div className="font-medium">{result.title}</div>
          <div className="text-zinc-500">{company}</div>
          {result.fit_score !== null && (
            <div className={`font-semibold ${scoreColor}`}>Fit score: {result.fit_score}</div>
          )}
          {result.eligible_from_turkey && (
            <div className="text-zinc-500 text-xs">Eligible from Turkey: {result.eligible_from_turkey}</div>
          )}
          {result.ai_canary && (
            <div className="rounded bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-700">
              ⚠ Canary detected: <span className="font-mono">{result.canary_snippet}</span>
              <br />Draft will be marked <strong>review_manually</strong> — you decide whether to apply.
            </div>
          )}
        </div>
        <div className="flex gap-3">
          <Button onClick={() => router.push('/jobs?status=queued')} size="sm">View jobs</Button>
          <Button variant="outline" size="sm" onClick={() => {
            setStep('form'); setResult(null); setUrl(''); setJobText(''); setCompany(''); setLocation(''); setTitle('')
            setExtracted(false); extractedRef.current = false
          }}>
            Add another
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="max-w-xl mx-auto py-8 px-6 space-y-5">
      <h1 className="text-xl font-bold">Add job manually</h1>

      {step === 'needs_paste' && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-700">
          {pasteReason}. Paste the full job description below.
        </div>
      )}

      <form onSubmit={submit} className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="url">Job URL <span className="text-zinc-400 font-normal">(optional — LinkedIn/Kariyer.net will ask you to paste)</span></Label>
          <Input id="url" placeholder="https://boards.greenhouse.io/company/jobs/123" value={url}
            onChange={e => setUrl(e.target.value)} disabled={step === 'needs_paste'} />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="text">
              Job description text {step === 'needs_paste' ? <span className="text-red-500">*</span> : <span className="text-zinc-400 font-normal">(paste LinkedIn / Kariyer.net posting here)</span>}
            </Label>
            {extracted && (
              <span className="text-xs text-emerald-600">✓ Fields auto-extracted</span>
            )}
          </div>
          <Textarea id="text" placeholder="Paste the full job description here — title, company and location will be auto-extracted…" value={jobText}
            onChange={e => handleTextChange(e.target.value)} rows={8}
            className={step === 'needs_paste' ? 'border-amber-300' : ''} />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="company">Company name <span className="text-red-500">*</span></Label>
            <Input id="company" placeholder="Acme Corp" value={company}
              onChange={e => setCompany(e.target.value)} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="location">Location</Label>
            <Input id="location" placeholder="Remote / Istanbul, TR" value={location}
              onChange={e => setLocation(e.target.value)} />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="title">Job title <span className="text-zinc-400 font-normal">(auto-detected if blank)</span></Label>
          <Input id="title" placeholder="Software Engineer" value={title}
            onChange={e => setTitle(e.target.value)} />
        </div>

        {error && <p className="text-sm text-red-500">{error}</p>}

        <Button type="submit" disabled={loading} className="w-full">
          {loading ? 'Adding…' : 'Add job + score'}
        </Button>
      </form>
    </div>
  )
}
