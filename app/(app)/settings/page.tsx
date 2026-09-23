'use client'

import { useEffect, useState, useCallback } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Loader2, Save, X, Plus, ExternalLink } from 'lucide-react'

interface Preferences {
  target_roles: string[]
  min_salary_usd: number
  min_salary_try: number
  work_types: string[]
  preferred_countries: string[]
  blacklisted_companies: string[]
  max_emails_per_day: number
  gmail_email: string | null
}

const DEFAULTS: Preferences = {
  target_roles: ['Backend Engineer', 'Full-Stack Engineer', 'ML Engineer', 'Data Engineer'],
  min_salary_usd: 0,
  min_salary_try: 0,
  work_types: ['remote'],
  preferred_countries: ['worldwide', 'EMEA', 'Europe', 'Turkey'],
  blacklisted_companies: [],
  max_emails_per_day: 20,
  gmail_email: null,
}

function TagInput({ tags, onChange, placeholder }: { tags: string[]; onChange: (t: string[]) => void; placeholder?: string }) {
  const [input, setInput] = useState('')
  function add() {
    const v = input.trim()
    if (v && !tags.includes(v)) onChange([...tags, v])
    setInput('')
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {tags.map(t => (
          <span key={t} className="flex items-center gap-1 bg-zinc-100 text-zinc-700 rounded px-2 py-0.5 text-xs">
            {t}
            <button type="button" onClick={() => onChange(tags.filter(x => x !== t))}><X size={10} /></button>
          </span>
        ))}
      </div>
      <div className="flex gap-2">
        <Input value={input} onChange={e => setInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add() } }} placeholder={placeholder ?? 'Add & press Enter'} className="h-7 text-xs" />
        <Button type="button" size="sm" variant="outline" onClick={add} className="h-7 text-xs px-2"><Plus size={12} /></Button>
      </div>
    </div>
  )
}

export default function SettingsPage() {
  const [prefs, setPrefs] = useState<Preferences>(DEFAULTS)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/preferences')
    const data = await res.json()
    if (data.preferences) setPrefs({ ...DEFAULTS, ...data.preferences })
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  function set<K extends keyof Preferences>(key: K, value: Preferences[K]) {
    setPrefs(p => ({ ...p, [key]: value }))
  }

  async function save() {
    setSaving(true)
    await fetch('/api/preferences', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(prefs) })
    setSaving(false)
    setSaved(true)
    setTimeout(() => setSaved(false), 2000)
  }

  if (loading) return <div className="flex items-center justify-center h-64"><Loader2 className="animate-spin text-zinc-400" /></div>

  return (
    <div className="max-w-2xl mx-auto py-8 px-6 space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Settings</h1>
        <div className="flex items-center gap-2">
          {saved && <span className="text-sm text-emerald-600">Saved</span>}
          <Button onClick={save} disabled={saving} size="sm">
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Save
          </Button>
        </div>
      </div>

      {/* Job preferences */}
      <Card>
        <CardHeader><CardTitle>Job Preferences</CardTitle></CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-1.5">
            <Label>Target Roles</Label>
            <TagInput tags={prefs.target_roles} onChange={v => set('target_roles', v)} placeholder="e.g. Backend Engineer" />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>Min Salary (USD/year)</Label>
              <Input type="number" value={prefs.min_salary_usd} onChange={e => set('min_salary_usd', Number(e.target.value))} />
            </div>
            <div className="space-y-1.5">
              <Label>Min Salary (TRY/year)</Label>
              <Input type="number" value={prefs.min_salary_try} onChange={e => set('min_salary_try', Number(e.target.value))} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>Work Types</Label>
            <TagInput tags={prefs.work_types} onChange={v => set('work_types', v)} placeholder="remote / hybrid / onsite" />
          </div>
          <div className="space-y-1.5">
            <Label>Preferred Countries / Regions</Label>
            <TagInput tags={prefs.preferred_countries} onChange={v => set('preferred_countries', v)} placeholder="worldwide / EMEA / Turkey" />
          </div>
        </CardContent>
      </Card>

      {/* Email limits */}
      <Card>
        <CardHeader><CardTitle>Email Limits</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <Label>Max emails per day</Label>
            <Input type="number" min={1} max={50} value={prefs.max_emails_per_day} onChange={e => set('max_emails_per_day', Number(e.target.value))} className="w-24" />
            <p className="text-xs text-zinc-400">Sends are spaced 2–8 minutes apart automatically.</p>
          </div>
        </CardContent>
      </Card>

      {/* Blacklist */}
      <Card>
        <CardHeader><CardTitle>Blacklisted Companies</CardTitle></CardHeader>
        <CardContent>
          <TagInput tags={prefs.blacklisted_companies} onChange={v => set('blacklisted_companies', v)} placeholder="Company name" />
          <p className="text-xs text-zinc-400 mt-2">Jobs from these companies are automatically skipped.</p>
        </CardContent>
      </Card>

      {/* Gmail */}
      <Card>
        <CardHeader><CardTitle>Gmail Integration</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {prefs.gmail_email ? (
            <div className="flex items-center gap-3">
              <div className="h-2 w-2 rounded-full bg-emerald-500" />
              <span className="text-sm">Connected: <strong>{prefs.gmail_email}</strong></span>
              <a href="/api/gmail/connect" className="text-xs text-blue-600 hover:underline flex items-center gap-1">
                Reconnect <ExternalLink size={10} />
              </a>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-sm text-zinc-500">Connect Gmail to send applications from your own address.</p>
              <Button asChild variant="outline" size="sm">
                <a href="/api/gmail/connect"><ExternalLink size={14} /> Connect Gmail</a>
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
