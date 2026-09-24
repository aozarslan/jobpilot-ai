'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { formatDistanceToNow } from 'date-fns'

interface SpecApp {
  id: string
  status: string
  email_body: string | null
  cv_highlights: string[] | null
}

interface Props {
  id: string
  name: string
  careersUrl: string | null
  inferred: boolean
  country: string | null
  isTurkish: boolean
  lastCheckedAt: Date | null
  speculativeEmail: string | null
  speculativeEmailSource: string | null
  speculativeEmailKvkk: boolean
  speculativeLastSentAt: Date | null
  speculativeApp: SpecApp | null
}

export default function CompanyRow({
  id, name, careersUrl, inferred, country, isTurkish, lastCheckedAt,
  speculativeEmail, speculativeEmailSource, speculativeEmailKvkk, speculativeLastSentAt, speculativeApp,
}: Props) {
  const router = useRouter()
  const [checking, setChecking] = useState(false)
  const [checkedAt, setCheckedAt] = useState<Date | null>(lastCheckedAt)

  // Speculative state
  const [drafting, setDrafting] = useState(false)
  const [approving, setApproving] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [currentApp, setCurrentApp] = useState<SpecApp | null>(speculativeApp)
  const [emailBody, setEmailBody] = useState(speculativeApp?.email_body ?? '')
  const [msg, setMsg] = useState('')
  const [currentSpecEmail, setCurrentSpecEmail] = useState(speculativeEmail)
  const [currentKvkk, setCurrentKvkk] = useState(speculativeEmailKvkk)
  const [settingEmail, setSettingEmail] = useState(false)
  const [newEmail, setNewEmail] = useState('')
  const [newEmailSource, setNewEmailSource] = useState('')
  const [savingEmail, setSavingEmail] = useState(false)

  async function handleCheck() {
    setChecking(true)
    try {
      const res = await fetch(`/api/companies/${id}/check`, { method: 'POST' })
      if (res.ok) {
        const data = await res.json()
        setCheckedAt(new Date(data.last_checked_at))
        router.refresh()
      }
    } finally {
      setChecking(false)
    }
  }

  async function handleDraft() {
    setDrafting(true)
    setMsg('')
    try {
      const res = await fetch(`/api/companies/${id}/speculative/draft`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) {
        setMsg(data.error ?? 'Draft failed')
        return
      }
      setCurrentApp({ id: data.applicationId, status: 'draft', email_body: data.email_body, cv_highlights: data.cv_highlights })
      setEmailBody(data.email_body ?? '')
      setExpanded(true)
    } finally {
      setDrafting(false)
    }
  }

  async function handleApprove() {
    if (!currentApp) return
    setApproving(true)
    setMsg('')
    try {
      const res = await fetch(`/api/companies/${id}/speculative/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ applicationId: currentApp.id, email_body: emailBody }),
      })
      const data = await res.json()
      if (!res.ok) {
        setMsg(data.error ?? 'Approve failed')
        return
      }
      setCurrentApp(prev => prev ? { ...prev, status: 'approved' } : prev)
      setMsg(`Queued for ${new Date(data.scheduledAt).toLocaleTimeString()}`)
    } finally {
      setApproving(false)
    }
  }

  async function handleSaveEmail() {
    setSavingEmail(true)
    setMsg('')
    try {
      const res = await fetch(`/api/companies/${id}/speculative/email`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: newEmail, source_url: newEmailSource }),
      })
      const data = await res.json()
      if (!res.ok) { setMsg(data.error ?? 'Save failed'); return }
      setCurrentSpecEmail(newEmail)
      setCurrentKvkk(data.kvkk ?? false)
      setSettingEmail(false)
      setNewEmail('')
      setNewEmailSource('')
    } finally {
      setSavingEmail(false)
    }
  }

  const specStatus = currentApp?.status
  const canDraft = !!currentSpecEmail && !specStatus
  const canApprove = specStatus === 'draft'
  const isSentOrApproved = specStatus === 'approved' || specStatus === 'sent'

  return (
    <>
      <tr className="border-b border-zinc-100 hover:bg-zinc-50">
        <td className="px-4 py-3 text-sm font-medium text-zinc-900 max-w-[160px] truncate">
          {name}
        </td>
        <td className="px-4 py-3 text-xs text-zinc-500">
          {isTurkish ? 'TR' : (country ?? '—')}
        </td>
        <td className="px-4 py-3 text-sm max-w-[240px]">
          {careersUrl ? (
            <a href={careersUrl} target="_blank" rel="noopener noreferrer"
              className="text-blue-600 hover:underline truncate block">
              {careersUrl}
              {inferred && <span className="ml-1 text-xs text-zinc-400">(inferred)</span>}
            </a>
          ) : (
            <span className="text-zinc-400">—</span>
          )}
        </td>
        <td className="px-4 py-3 text-xs max-w-[220px]">
          {currentSpecEmail ? (
            <span className="flex items-center gap-1 flex-wrap">
              <span className="text-zinc-700 truncate">{currentSpecEmail}</span>
              {speculativeEmailSource && (
                <a href={speculativeEmailSource} target="_blank" rel="noopener noreferrer"
                  className="text-zinc-400 hover:text-blue-500 flex-shrink-0" title="Source page">
                  ↗
                </a>
              )}
              {currentKvkk && (
                <span
                  className="px-1 py-0.5 text-[10px] rounded bg-amber-100 text-amber-700 font-medium flex-shrink-0"
                  title="Found on KVKK/privacy page — verify this is a valid recruiting address before sending"
                >
                  kvkk
                </span>
              )}
              {speculativeLastSentAt && (
                <span className="text-zinc-400" title={speculativeLastSentAt.toISOString()}>
                  · sent {formatDistanceToNow(speculativeLastSentAt, { addSuffix: true })}
                </span>
              )}
            </span>
          ) : settingEmail ? (
            <span className="flex flex-col gap-1">
              <input
                placeholder="hr@company.com"
                value={newEmail}
                onChange={e => setNewEmail(e.target.value)}
                className="border border-zinc-200 rounded px-1.5 py-0.5 text-xs w-full focus:outline-none"
              />
              <input
                placeholder="Source URL"
                value={newEmailSource}
                onChange={e => setNewEmailSource(e.target.value)}
                className="border border-zinc-200 rounded px-1.5 py-0.5 text-xs w-full focus:outline-none"
              />
              <span className="flex gap-1 mt-0.5">
                <button onClick={handleSaveEmail} disabled={savingEmail || !newEmail || !newEmailSource}
                  className="px-2 py-0.5 text-xs rounded bg-violet-600 text-white disabled:opacity-50">
                  {savingEmail ? '…' : 'Save'}
                </button>
                <button onClick={() => setSettingEmail(false)}
                  className="px-2 py-0.5 text-xs rounded bg-zinc-100 text-zinc-600">
                  Cancel
                </button>
              </span>
            </span>
          ) : (
            <button onClick={() => setSettingEmail(true)}
              className="text-zinc-400 hover:text-violet-500 text-xs underline-offset-2 hover:underline">
              + set email
            </button>
          )}
        </td>
        <td className="px-4 py-3 text-xs text-zinc-500 whitespace-nowrap">
          {checkedAt
            ? formatDistanceToNow(checkedAt, { addSuffix: true })
            : <span className="text-amber-600">never</span>}
        </td>
        <td className="px-4 py-3">
          <div className="flex items-center gap-2">
            <button
              onClick={handleCheck}
              disabled={checking}
              className="px-3 py-1 text-xs rounded bg-zinc-100 hover:bg-zinc-200 text-zinc-700 disabled:opacity-50 transition-colors"
            >
              {checking ? 'Saving…' : 'Checked'}
            </button>
            {canDraft && (
              <button
                onClick={handleDraft}
                disabled={drafting}
                className="px-3 py-1 text-xs rounded bg-violet-100 hover:bg-violet-200 text-violet-700 disabled:opacity-50 transition-colors"
              >
                {drafting ? 'Drafting…' : 'Draft'}
              </button>
            )}
            {specStatus === 'draft' && (
              <button
                onClick={() => setExpanded(e => !e)}
                className="px-3 py-1 text-xs rounded bg-amber-100 hover:bg-amber-200 text-amber-700 transition-colors"
              >
                {expanded ? 'Hide' : 'Review'}
              </button>
            )}
            {isSentOrApproved && (
              <span className="px-2 py-0.5 text-xs rounded bg-green-100 text-green-700">
                {specStatus}
              </span>
            )}
          </div>
        </td>
      </tr>
      {expanded && currentApp && (
        <tr className="bg-violet-50 border-b border-zinc-100">
          <td colSpan={6} className="px-4 py-3">
            <div className="space-y-2">
              <div className="text-xs font-medium text-zinc-500 uppercase tracking-wide">
                Speculative draft — {name} · To: {speculativeEmail}
              </div>
              <textarea
                value={emailBody}
                onChange={e => setEmailBody(e.target.value)}
                rows={6}
                className="w-full text-sm border border-zinc-200 rounded p-2 font-mono resize-y focus:outline-none focus:ring-1 focus:ring-violet-400"
              />
              {currentApp.cv_highlights?.length ? (
                <div className="text-xs text-zinc-500">
                  <span className="font-medium">CV highlights:</span>{' '}
                  {currentApp.cv_highlights.map((h, i) => <span key={i} className="block ml-2">• {h}</span>)}
                </div>
              ) : null}
              <div className="flex items-center gap-3">
                {canApprove && (
                  <button
                    onClick={handleApprove}
                    disabled={approving}
                    className="px-4 py-1.5 text-xs rounded bg-violet-600 hover:bg-violet-700 text-white disabled:opacity-50 transition-colors"
                  >
                    {approving ? 'Approving…' : 'Approve & Queue'}
                  </button>
                )}
                {msg && <span className="text-xs text-zinc-500">{msg}</span>}
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  )
}
