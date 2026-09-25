'use client'

import { useState, useEffect } from 'react'
import { Badge } from '@/components/ui/badge'

interface AppRow {
  id: string
  job_id: string | null
  company_name: string
  title: string
  status: string
  created_at: string
  sent_at: string | null
  source: string | null
}

const STATUS_LABELS: Record<string, string> = {
  draft: 'Draft',
  approved: 'Approved',
  sent: 'Sent',
  applied_via_ats: 'Applied (ATS)',
  replied: 'Replied',
  interview: 'Interview',
  rejected: 'Rejected',
  review_manually: 'Review manually',
  withdrawn: 'Withdrawn',
}

const STATUS_VARIANT: Record<string, 'success' | 'warning' | 'danger' | 'info' | 'outline'> = {
  sent: 'info',
  applied_via_ats: 'info',
  replied: 'warning',
  interview: 'success',
  rejected: 'danger',
  draft: 'outline',
  approved: 'warning',
  review_manually: 'outline',
  withdrawn: 'outline',
}

const ALLOWED_STATUSES = ['draft', 'approved', 'sent', 'applied_via_ats', 'replied', 'interview', 'rejected', 'withdrawn']

export default function AppliedPage() {
  const [rows, setRows] = useState<AppRow[]>([])
  const [loading, setLoading] = useState(true)
  const [updating, setUpdating] = useState<string | null>(null)
  const [msg, setMsg] = useState('')

  useEffect(() => {
    fetch('/api/applications/list')
      .then(r => r.json())
      .then(d => { setRows(d.applications ?? []); setLoading(false) })
      .catch(() => setLoading(false))
  }, [])

  async function updateStatus(id: string, status: string) {
    setUpdating(id)
    setMsg('')
    try {
      const res = await fetch(`/api/applications/${id}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      })
      const data = await res.json()
      if (data.ok) {
        setRows(prev => prev.map(r => r.id === id ? { ...r, status } : r))
        setMsg('Updated')
        setTimeout(() => setMsg(''), 2000)
      } else {
        setMsg(data.error ?? 'Error')
      }
    } finally {
      setUpdating(null)
    }
  }

  if (loading) return <div className="max-w-3xl mx-auto py-8 px-6 text-sm text-zinc-500">Loading…</div>

  return (
    <div className="max-w-3xl mx-auto py-8 px-6 space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Applied History</h1>
        <div className="flex items-center gap-3">
          <a href="/dashboard" className="text-xs text-blue-600 hover:underline">Back to dashboard</a>
          {msg && <span className="text-xs text-emerald-600">{msg}</span>}
        </div>
      </div>
      <p className="text-xs text-zinc-400">{rows.length} applications</p>

      <div className="space-y-2">
        {rows.length === 0 && (
          <p className="text-sm text-zinc-400 py-8 text-center">No applications yet.</p>
        )}
        {rows.map(row => (
          <div key={row.id} className="flex items-center gap-3 rounded-lg border border-zinc-200 bg-white px-3 py-2.5 text-xs">
            <div className="flex-1 min-w-0">
              <div className="font-medium text-zinc-800 truncate">{row.company_name}</div>
              <div className="text-zinc-500 truncate">{row.title}</div>
              <div className="text-zinc-400 mt-0.5">
                {row.sent_at
                  ? `Sent ${new Date(row.sent_at).toLocaleDateString()}`
                  : `Created ${new Date(row.created_at).toLocaleDateString()}`}
              </div>
            </div>
            <Badge variant={STATUS_VARIANT[row.status] ?? 'outline'} className="shrink-0">
              {STATUS_LABELS[row.status] ?? row.status}
            </Badge>
            <select
              className="text-xs border border-zinc-200 rounded px-1.5 py-1 bg-white text-zinc-600"
              value={row.status}
              disabled={updating === row.id}
              onChange={e => updateStatus(row.id, e.target.value)}
            >
              {ALLOWED_STATUSES.map(s => (
                <option key={s} value={s}>{STATUS_LABELS[s] ?? s}</option>
              ))}
            </select>
          </div>
        ))}
      </div>
    </div>
  )
}
