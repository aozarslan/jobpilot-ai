'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { formatSalary } from '@/lib/utils'
import {
  ChevronDown, ChevronUp, ExternalLink, Send, X, Ban,
  Loader2, RefreshCw, Wand2, CheckCircle2, Clock, Copy, AlertTriangle
} from 'lucide-react'

const AGGREGATOR_SOURCES = ['wwr', 'remoteok', 'remotive', 'himalayas']

interface Job {
  id: string; company_name: string; title: string; location: string
  remote_eligible: boolean | null; apply_url: string | null; direct_apply_url: string | null; source: string
  salary_min: number | null; salary_max: number | null; salary_currency: string
  description: string; ai_canary: boolean | null; canary_snippet: string | null
  job_scores: { fit_score: number; eligible_from_turkey: string; seniority_match: string; matching_skills: string[]; missing_skills: string[]; red_flags: string[]; reason: string }[]
  applications: { id: string; status: string; cover_letter: string; email_body: string; apply_email: string | null }[]
}

function getCanonicalApplyUrl(job: Job): string | null {
  if (AGGREGATOR_SOURCES.includes(job.source)) return job.direct_apply_url
  return job.apply_url
}

/** Strip "CompanyName: " prefix from titles (WWR sometimes includes it). */
function normalizeTitle(title: string): string {
  return title.replace(/^[^:]+:\s*/, '').toLowerCase().trim()
}

/** Keep one card per (company, normalized-title): prefer resolved direct URL, then higher score. */
function deduplicateJobs(jobList: Job[]): Job[] {
  const seen = new Map<string, Job>()
  for (const job of jobList) {
    const key = `${job.company_name.toLowerCase()}::${normalizeTitle(job.title)}`
    const prev = seen.get(key)
    if (!prev) { seen.set(key, job); continue }
    const prevUrl = getCanonicalApplyUrl(prev)
    const newUrl  = getCanonicalApplyUrl(job)
    if (newUrl && !prevUrl) { seen.set(key, job); continue }
    if (prevUrl && !newUrl) continue
    const prevScore = prev.job_scores?.[0]?.fit_score ?? 0
    const newScore  = job.job_scores?.[0]?.fit_score ?? 0
    if (newScore > prevScore) seen.set(key, job)
  }
  return [...seen.values()]
}

function ScoreBadge({ score }: { score: number }) {
  const variant = score >= 80 ? 'success' : score >= 65 ? 'warning' : 'danger'
  return <Badge variant={variant}>{score}</Badge>
}

function EligibleBadge({ eligible }: { eligible: string }) {
  if (eligible === 'yes') return <Badge variant="success">Turkey ✓</Badge>
  if (eligible === 'no') return <Badge variant="danger">Turkey ✗</Badge>
  return <Badge variant="warning">Turkey ?</Badge>
}

function JobCard({ job }: { job: Job }) {
  const router = useRouter()
  const score = job.job_scores?.[0]
  const app = job.applications?.[0]

  const [expanded, setExpanded] = useState(false)
  const [drafting, setDrafting] = useState(false)
  const [approving, setApproving] = useState(false)
  const [skipping, setSkipping] = useState(false)
  const [coverLetter, setCoverLetter] = useState(app?.cover_letter ?? '')
  const [emailBody, setEmailBody] = useState(app?.email_body ?? '')
  const [applyEmail, setApplyEmail] = useState(app?.apply_email ?? '')
  const [msg, setMsg] = useState('')

  async function draft() {
    setDrafting(true)
    setMsg('')
    try {
      const res = await fetch('/api/applications/draft', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: job.id }),
      })
      const data = await res.json()
      if (data.draft) {
        setCoverLetter(data.draft.cover_letter)
        setEmailBody(data.draft.email_body)
        setApplyEmail(data.draft.apply_email ?? '')
      } else {
        setMsg(data.error ?? 'Draft failed')
      }
      router.refresh()
    } catch (err) {
      setMsg((err as Error).message ?? 'Draft failed')
    } finally {
      setDrafting(false)
    }
  }

  async function approve() {
    setApproving(true)
    setMsg('')
    try {
      const canonicalUrl = getCanonicalApplyUrl(job)
      const isATS = !applyEmail && !!canonicalUrl
      const res = await fetch('/api/applications/approve', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          applicationId: app?.id,
          cover_letter: coverLetter,
          email_body: emailBody,
          apply_email: applyEmail || null,
          apply_via_ats: isATS,
        }),
      })
      const data = await res.json()
      if (data.ok) {
        setMsg(isATS ? 'Marked as applied (ATS)' : `Scheduled for ${new Date(data.scheduledAt).toLocaleTimeString()}`)
        router.refresh()
      } else {
        setMsg(data.error ?? 'Error')
      }
    } catch (err) {
      setMsg((err as Error).message ?? 'Error')
    } finally {
      setApproving(false)
    }
  }

  function copyText(text: string, label: string) {
    navigator.clipboard.writeText(text).then(() => {
      setMsg(`${label} copied!`)
      setTimeout(() => setMsg(''), 2000)
    })
  }

  async function skip() {
    setSkipping(true)
    try {
      await fetch(`/api/jobs/${job.id}/skip`, { method: 'POST' })
      router.refresh()
    } finally {
      setSkipping(false)
    }
  }

  async function blacklist() {
    await fetch(`/api/jobs/${job.id}/blacklist`, { method: 'POST' })
    router.refresh()
  }

  const canonicalUrl = getCanonicalApplyUrl(job)
  const hasATS = !!canonicalUrl && !app?.apply_email
  const isCanary = !!job.ai_canary

  return (
    <Card className={`transition-all ${isCanary ? 'border-red-300' : ''}`}>
      {isCanary && (
        <div className="bg-red-50 border-b border-red-200 px-4 py-2 flex items-center gap-2 text-xs text-red-700 rounded-t-lg">
          <AlertTriangle size={12} className="shrink-0" />
          <span><strong>AI canary detected</strong> — review manually before approving. Matched: <code className="font-mono">{job.canary_snippet?.slice(0, 80)}</code></span>
        </div>
      )}
      <CardHeader className="pb-2">
        <div className="flex items-start justify-between gap-3">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              {score && <ScoreBadge score={score.fit_score} />}
              {score && <EligibleBadge eligible={score.eligible_from_turkey} />}
              {score && <Badge variant="outline" className="text-xs">{score.seniority_match}</Badge>}
              {job.remote_eligible && <Badge variant="info" className="text-xs">Remote</Badge>}
              {isCanary && <Badge variant="danger" className="text-xs">⚠ canary</Badge>}
            </div>
            <h3 className="font-semibold text-sm mt-1.5">{normalizeTitle(job.title) || job.title}</h3>
            <p className="text-xs text-zinc-500">{job.company_name} · {job.location}</p>
            {(job.salary_min || job.salary_max) && (
              <p className="text-xs text-zinc-400 mt-0.5">{formatSalary(job.salary_min, job.salary_max, job.salary_currency)}</p>
            )}
            {score && <p className="text-xs text-zinc-500 mt-1 italic">"{score.reason}"</p>}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {app?.status === 'approved' && <span title="Queued to send"><Clock size={14} className="text-amber-500" /></span>}
            {app?.status === 'sent' && <span title="Sent"><CheckCircle2 size={14} className="text-emerald-500" /></span>}
            <button onClick={() => setExpanded(e => !e)} className="text-zinc-400 hover:text-zinc-700 p-1">
              {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </button>
          </div>
        </div>
      </CardHeader>

      {expanded && (
        <CardContent className="space-y-4 pt-0">
          {/* Score details */}
          {score && (
            <div className="grid grid-cols-2 gap-3 text-xs bg-zinc-50 rounded-lg p-3">
              <div>
                <p className="font-medium text-zinc-600 mb-1">Matching skills</p>
                <div className="flex flex-wrap gap-1">
                  {score.matching_skills.map(s => <Badge key={s} variant="success" className="text-[10px]">{s}</Badge>)}
                </div>
              </div>
              <div>
                <p className="font-medium text-zinc-600 mb-1">Missing skills</p>
                <div className="flex flex-wrap gap-1">
                  {score.missing_skills.map(s => <Badge key={s} variant="danger" className="text-[10px]">{s}</Badge>)}
                </div>
              </div>
              {score.red_flags.length > 0 && (
                <div className="col-span-2">
                  <p className="font-medium text-zinc-600 mb-1">Red flags</p>
                  <div className="flex flex-wrap gap-1">
                    {score.red_flags.map(f => <Badge key={f} variant="danger" className="text-[10px]">{f}</Badge>)}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Draft section */}
          {!app && (
            <Button onClick={draft} disabled={drafting} size="sm" variant="outline">
              {drafting ? <Loader2 size={14} className="animate-spin" /> : <Wand2 size={14} />}
              {drafting ? 'Drafting…' : 'Draft with Claude'}
            </Button>
          )}

          {(app || coverLetter) && (
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-zinc-600">Apply email</label>
                <div className="flex gap-2 items-center">
                  <Input value={applyEmail} onChange={e => setApplyEmail(e.target.value)} placeholder={hasATS ? 'ATS apply (no email needed)' : 'recruiting@company.com'} className="h-7 text-xs" />
                  {hasATS && canonicalUrl && (
                    <a href={canonicalUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-600 flex items-center gap-1 whitespace-nowrap hover:underline">
                      Open ATS <ExternalLink size={10} />
                    </a>
                  )}
                  {hasATS && coverLetter && (
                    <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => copyText(coverLetter, 'Cover letter')}>
                      <Copy size={10} /> Copy cover letter
                    </Button>
                  )}
                  {hasATS && emailBody && (
                    <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => copyText(emailBody, 'Email body')}>
                      <Copy size={10} /> Copy email
                    </Button>
                  )}
                </div>
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium text-zinc-600">Email body</label>
                  <span className="text-[10px] text-zinc-400">{emailBody.split(/\s+/).length} words</span>
                </div>
                <Textarea value={emailBody} onChange={e => setEmailBody(e.target.value)} className="min-h-[100px] text-xs" />
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium text-zinc-600">Cover letter</label>
                  <span className="text-[10px] text-zinc-400">{coverLetter.split(/\s+/).length} words</span>
                </div>
                <Textarea value={coverLetter} onChange={e => setCoverLetter(e.target.value)} className="min-h-[200px] text-xs" />
              </div>
              {app && (
                <Button onClick={draft} disabled={drafting} size="sm" variant="ghost" className="h-7 text-xs">
                  {drafting ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                  Redraft
                </Button>
              )}
            </div>
          )}

          {/* Action buttons */}
          <div className="flex items-center gap-2 pt-1">
            {app && app.status !== 'approved' && app.status !== 'sent' && app.status !== 'applied_via_ats' && (
              <Button onClick={approve} disabled={approving} size="sm" variant="success">
                {approving ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                {hasATS && !applyEmail ? 'Mark Applied (ATS)' : 'Approve & Queue'}
              </Button>
            )}
            <Button onClick={skip} disabled={skipping} size="sm" variant="outline">
              <X size={14} /> Skip
            </Button>
            <Button onClick={blacklist} size="sm" variant="ghost" className="text-red-500 hover:text-red-700">
              <Ban size={14} /> Blacklist company
            </Button>
            {msg && <span className="text-xs text-zinc-500">{msg}</span>}
          </div>
        </CardContent>
      )}
    </Card>
  )
}

export function DashboardClient({ jobs, counts }: { jobs: Job[]; counts: Record<string, number> }) {
  // Bug 4: hide aggregator jobs with no resolved direct apply URL
  const withApply = jobs.filter(job =>
    !AGGREGATOR_SOURCES.includes(job.source) || !!job.direct_apply_url
  )
  // Bug 2: deduplicate by (company, normalized-title)
  const visibleJobs = deduplicateJobs(withApply)

  return (
    <div className="max-w-3xl mx-auto py-8 px-6 space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Dashboard</h1>
        <div className="text-xs text-zinc-400">{visibleJobs.length} in queue</div>
      </div>

      {/* Pipeline summary */}
      <div className="grid grid-cols-4 gap-3">
        {[
          { label: 'Queued', key: 'queued', color: 'text-blue-600' },
          { label: 'Sent',   key: 'sent',   color: 'text-emerald-600' },
          { label: 'Replied',key: 'replied', color: 'text-purple-600' },
          { label: 'Interview',key:'interview',color:'text-amber-600' },
        ].map(({ label, key, color }) => (
          <div key={key} className="rounded-lg border border-zinc-200 bg-white p-3 text-center">
            <div className={`text-2xl font-bold ${color}`}>{counts[key] ?? 0}</div>
            <div className="text-xs text-zinc-500 mt-0.5">{label}</div>
          </div>
        ))}
      </div>

      {/* Job cards */}
      {visibleJobs.length === 0 ? (
        <div className="text-center py-16 text-zinc-400">
          <p className="text-sm">No jobs in queue.</p>
          <p className="text-xs mt-1">Run an ingest to find new opportunities.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {visibleJobs
            .sort((a, b) => (b.job_scores?.[0]?.fit_score ?? 0) - (a.job_scores?.[0]?.fit_score ?? 0))
            .map(job => <JobCard key={job.id} job={job} />)}
        </div>
      )}
    </div>
  )
}
