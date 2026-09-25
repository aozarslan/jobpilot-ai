'use client'

import { useEffect, useState, useCallback } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Loader2, Plus, X, RefreshCw, Save, CheckCircle2 } from 'lucide-react'

interface Skill { [category: string]: string[] }
interface Experience { company: string; role: string; start: string; end: string | null; location: string; remote: boolean; bullets: string[] }
interface Project { name: string; tech: string[]; description: string; url: string | null }
interface Education { institution: string; degree: string; field: string; start: string; end: string | null; courses: string[] }
interface Language { language: string; level: string }

interface CvVersion {
  variant: string; version: number; approved: boolean; filename: string; created_at: string
}

interface AnswerBank {
  location_timezone: string
  work_authorization: string
  heard_about: string
  proud_project: string
  notice_period: string
  salary_expectations: string
  portfolio_url: string
}

interface Profile {
  full_name: string; title: string; email: string; phone: string; location: string
  linkedin_url: string; github_url: string; summary: string
  skills: Skill; experience: Experience[]; projects: Project[]
  education: Education[]; languages: Language[]; certifications: { name: string; issuer: string; year: number | null }[]
  raw_cv_text: string; cv_pdf_url: string
  answer_bank: AnswerBank
}

const EMPTY_ANSWER_BANK: AnswerBank = {
  location_timezone: 'Istanbul, Türkiye (UTC+3)',
  work_authorization: 'Based in Turkey; open to contractor (B2B) or EOR employment',
  heard_about: '',
  proud_project: '',
  notice_period: '',
  salary_expectations: '',
  portfolio_url: '',
}

const EMPTY_PROFILE: Profile = {
  full_name: '', title: '', email: '', phone: '', location: '',
  linkedin_url: '', github_url: '', summary: '',
  skills: { languages: [], backend: [], frontend: [], ai_ml: [], databases: [], devops: [] },
  experience: [], projects: [], education: [], languages: [], certifications: [],
  raw_cv_text: '', cv_pdf_url: '',
  answer_bank: { ...EMPTY_ANSWER_BANK },
}

function TagInput({ tags, onChange }: { tags: string[]; onChange: (t: string[]) => void }) {
  const [input, setInput] = useState('')
  function add() {
    const v = input.trim()
    if (v && !tags.includes(v)) onChange([...tags, v])
    setInput('')
  }
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap gap-1.5">
        {tags.map(t => (
          <span key={t} className="flex items-center gap-1 bg-zinc-100 text-zinc-700 rounded px-2 py-0.5 text-xs">
            {t}
            <button type="button" onClick={() => onChange(tags.filter(x => x !== t))}><X size={10} /></button>
          </span>
        ))}
      </div>
      <div className="flex gap-2">
        <Input
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add() } }}
          placeholder="Add & press Enter"
          className="h-7 text-xs"
        />
        <Button type="button" size="sm" variant="outline" onClick={add} className="h-7 text-xs px-2">Add</Button>
      </div>
    </div>
  )
}

export default function ProfilePage() {
  const [profile, setProfile] = useState<Profile>(EMPTY_PROFILE)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [parsing, setParsing] = useState(false)
  const [cvText, setCvText] = useState('')
  const [savedMsg, setSavedMsg] = useState('')
  const [cvVersions, setCvVersions] = useState<CvVersion[]>([])
  const [approvingCv, setApprovingCv] = useState<string | null>(null)

  const load = useCallback(async () => {
    const [profileRes, cvRes] = await Promise.all([
      fetch('/api/profile'),
      fetch('/api/cv/versions'),
    ])
    const profileData = await profileRes.json()
    const cvData = await cvRes.json().catch(() => ({ versions: [] }))
    if (profileData.profile) setProfile({
    ...EMPTY_PROFILE,
    ...profileData.profile,
    answer_bank: { ...EMPTY_ANSWER_BANK, ...(profileData.profile.answer_bank ?? {}) },
  })
    if (cvData.versions) setCvVersions(cvData.versions)
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  function set(key: keyof Profile, value: unknown) {
    setProfile(p => ({ ...p, [key]: value }))
  }

  async function save() {
    setSaving(true)
    await fetch('/api/profile', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(profile) })
    setSaving(false)
    setSavedMsg('Saved')
    setTimeout(() => setSavedMsg(''), 2000)
  }

  async function parseCV() {
    if (!cvText.trim()) return
    setParsing(true)
    const res = await fetch('/api/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rawText: cvText }),
    })
    const data = await res.json()
    if (data.profile) setProfile(p => ({ ...p, ...data.profile, raw_cv_text: cvText }))
    setParsing(false)
  }

  async function approveCv(variant: string, version: number) {
    setApprovingCv(`${variant}-${version}`)
    await fetch('/api/cv/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ variant, version }),
    })
    await load()
    setApprovingCv(null)
  }

  async function unapproveCv(variant: string, version: number) {
    setApprovingCv(`${variant}-${version}`)
    await fetch('/api/cv/approve', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ variant, version }),
    })
    await load()
    setApprovingCv(null)
  }

  if (loading) return (
    <div className="flex items-center justify-center h-64">
      <Loader2 className="animate-spin text-zinc-400" size={24} />
    </div>
  )

  const skillCategories = Object.keys(profile.skills ?? {})

  return (
    <div className="max-w-3xl mx-auto py-8 px-6 space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Profile</h1>
        <div className="flex items-center gap-2">
          {savedMsg && <span className="text-sm text-emerald-600">{savedMsg}</span>}
          <Button onClick={save} disabled={saving} size="sm">
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
            Save
          </Button>
        </div>
      </div>

      {/* CV Parser */}
      <Card>
        <CardHeader>
          <CardTitle>CV Parser</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-zinc-500">Paste your CV text to auto-fill the profile fields using Claude.</p>
          <Textarea
            value={cvText}
            onChange={e => setCvText(e.target.value)}
            placeholder="Paste CV text here…"
            className="min-h-[100px] text-xs font-mono"
          />
          <Button onClick={parseCV} disabled={parsing || !cvText.trim()} size="sm" variant="outline">
            {parsing ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            {parsing ? 'Parsing with Claude…' : 'Parse CV'}
          </Button>
        </CardContent>
      </Card>

      {/* Basic Info */}
      <Card>
        <CardHeader><CardTitle>Basic Info</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-2 gap-4">
          {([
            ['full_name', 'Full Name'], ['title', 'Title'], ['email', 'Email'], ['phone', 'Phone'],
            ['location', 'Location'], ['linkedin_url', 'LinkedIn URL'], ['github_url', 'GitHub URL'],
          ] as [keyof Profile, string][]).map(([key, label]) => (
            <div key={key} className="space-y-1">
              <Label>{label}</Label>
              <Input value={(profile[key] as string) ?? ''} onChange={e => set(key, e.target.value)} />
            </div>
          ))}
          <div className="col-span-2 space-y-1">
            <Label>Summary</Label>
            <Textarea value={profile.summary ?? ''} onChange={e => set('summary', e.target.value)} className="min-h-[80px]" />
          </div>
        </CardContent>
      </Card>

      {/* Skills */}
      <Card>
        <CardHeader><CardTitle>Skills</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-2 gap-5">
          {skillCategories.map(cat => (
            <div key={cat} className="space-y-1.5">
              <Label className="capitalize">{cat.replace('_', ' ')}</Label>
              <TagInput
                tags={profile.skills[cat] ?? []}
                onChange={tags => set('skills', { ...profile.skills, [cat]: tags })}
              />
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Experience */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>Experience</CardTitle>
            <Button size="sm" variant="outline" onClick={() => set('experience', [...profile.experience, { company: '', role: '', start: '', end: null, location: '', remote: false, bullets: [] }])}>
              <Plus size={14} /> Add
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
          {profile.experience.map((exp, i) => (
            <div key={i} className="space-y-3 pb-4 border-b border-zinc-100 last:border-0">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">{exp.company || `Experience ${i + 1}`}</span>
                <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => set('experience', profile.experience.filter((_, j) => j !== i))}>
                  <X size={12} />
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1"><Label>Company</Label><Input value={exp.company} onChange={e => { const ex = [...profile.experience]; ex[i] = { ...ex[i], company: e.target.value }; set('experience', ex) }} /></div>
                <div className="space-y-1"><Label>Role</Label><Input value={exp.role} onChange={e => { const ex = [...profile.experience]; ex[i] = { ...ex[i], role: e.target.value }; set('experience', ex) }} /></div>
                <div className="space-y-1"><Label>Start</Label><Input value={exp.start} onChange={e => { const ex = [...profile.experience]; ex[i] = { ...ex[i], start: e.target.value }; set('experience', ex) }} /></div>
                <div className="space-y-1"><Label>End</Label><Input value={exp.end ?? ''} placeholder="Present" onChange={e => { const ex = [...profile.experience]; ex[i] = { ...ex[i], end: e.target.value || null }; set('experience', ex) }} /></div>
                <div className="space-y-1"><Label>Location</Label><Input value={exp.location} onChange={e => { const ex = [...profile.experience]; ex[i] = { ...ex[i], location: e.target.value }; set('experience', ex) }} /></div>
              </div>
              <div className="space-y-1">
                <Label>Bullet Points (one per line)</Label>
                <Textarea
                  value={exp.bullets.join('\n')}
                  onChange={e => { const ex = [...profile.experience]; ex[i] = { ...ex[i], bullets: e.target.value.split('\n') }; set('experience', ex) }}
                  className="min-h-[80px] text-xs"
                />
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Projects */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>Projects</CardTitle>
            <Button size="sm" variant="outline" onClick={() => set('projects', [...profile.projects, { name: '', tech: [], description: '', url: null }])}>
              <Plus size={14} /> Add
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {profile.projects.map((proj, i) => (
            <div key={i} className="space-y-3 pb-4 border-b border-zinc-100 last:border-0">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">{proj.name || `Project ${i + 1}`}</span>
                <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => set('projects', profile.projects.filter((_, j) => j !== i))}>
                  <X size={12} />
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1"><Label>Name</Label><Input value={proj.name} onChange={e => { const p = [...profile.projects]; p[i] = { ...p[i], name: e.target.value }; set('projects', p) }} /></div>
                <div className="space-y-1"><Label>URL</Label><Input value={proj.url ?? ''} onChange={e => { const p = [...profile.projects]; p[i] = { ...p[i], url: e.target.value || null }; set('projects', p) }} /></div>
                <div className="col-span-2 space-y-1"><Label>Description</Label><Textarea value={proj.description} onChange={e => { const p = [...profile.projects]; p[i] = { ...p[i], description: e.target.value }; set('projects', p) }} className="min-h-[60px] text-xs" /></div>
                <div className="col-span-2 space-y-1">
                  <Label>Tech Stack</Label>
                  <TagInput tags={proj.tech} onChange={tech => { const p = [...profile.projects]; p[i] = { ...p[i], tech }; set('projects', p) }} />
                </div>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Education */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>Education</CardTitle>
            <Button size="sm" variant="outline" onClick={() => set('education', [...profile.education, { institution: '', degree: '', field: '', start: '', end: null, courses: [] }])}>
              <Plus size={14} /> Add
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {profile.education.map((edu, i) => (
            <div key={i} className="space-y-3 pb-4 border-b border-zinc-100 last:border-0">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">{edu.institution || `Education ${i + 1}`}</span>
                <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => set('education', profile.education.filter((_, j) => j !== i))}>
                  <X size={12} />
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1"><Label>Institution</Label><Input value={edu.institution} onChange={e => { const ed = [...profile.education]; ed[i] = { ...ed[i], institution: e.target.value }; set('education', ed) }} /></div>
                <div className="space-y-1"><Label>Degree</Label><Input value={edu.degree} onChange={e => { const ed = [...profile.education]; ed[i] = { ...ed[i], degree: e.target.value }; set('education', ed) }} /></div>
                <div className="space-y-1"><Label>Field</Label><Input value={edu.field} onChange={e => { const ed = [...profile.education]; ed[i] = { ...ed[i], field: e.target.value }; set('education', ed) }} /></div>
                <div className="space-y-1"><Label>Start</Label><Input value={edu.start} onChange={e => { const ed = [...profile.education]; ed[i] = { ...ed[i], start: e.target.value }; set('education', ed) }} /></div>
                <div className="space-y-1"><Label>End</Label><Input value={edu.end ?? ''} placeholder="Present" onChange={e => { const ed = [...profile.education]; ed[i] = { ...ed[i], end: e.target.value || null }; set('education', ed) }} /></div>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Languages */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>Languages</CardTitle>
            <Button size="sm" variant="outline" onClick={() => set('languages', [...profile.languages, { language: '', level: '' }])}>
              <Plus size={14} /> Add
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {profile.languages.map((lang, i) => (
            <div key={i} className="flex items-center gap-3">
              <Input value={lang.language} placeholder="Language" onChange={e => { const l = [...profile.languages]; l[i] = { ...l[i], language: e.target.value }; set('languages', l) }} />
              <Input value={lang.level} placeholder="Level (e.g. Professional)" onChange={e => { const l = [...profile.languages]; l[i] = { ...l[i], level: e.target.value }; set('languages', l) }} />
              <Button size="icon" variant="ghost" className="h-8 w-8 shrink-0" onClick={() => set('languages', profile.languages.filter((_, j) => j !== i))}>
                <X size={12} />
              </Button>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Answer Bank */}
      <Card>
        <CardHeader><CardTitle>Answer Bank</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <p className="text-xs text-zinc-500">Pre-approved answers for common ATS form questions. Copy buttons appear on each job card.</p>
          {([
            ['location_timezone',  'Location / Timezone',     'Istanbul, Türkiye (UTC+3)'],
            ['work_authorization', 'Work Authorization',       'Based in Turkey; open to contractor (B2B) or EOR employment'],
            ['heard_about',        'How did you hear about us?', 'e.g. LinkedIn, company blog, a referral…'],
            ['proud_project',      'Project you\'re proud of',  'Describe a project highlight…'],
            ['notice_period',      'Notice Period',             'e.g. 2 weeks'],
            ['salary_expectations','Salary Expectations',       'Leave blank to fill manually'],
            ['portfolio_url',      'Portfolio / Personal Site', 'https://…'],
          ] as [keyof AnswerBank, string, string][]).map(([key, label, placeholder]) => (
            <div key={key} className="space-y-1">
              <Label>{label}</Label>
              {key === 'heard_about' || key === 'proud_project' ? (
                <Textarea
                  value={profile.answer_bank[key]}
                  onChange={e => set('answer_bank', { ...profile.answer_bank, [key]: e.target.value })}
                  placeholder={placeholder}
                  className="min-h-[60px] text-xs"
                />
              ) : (
                <Input
                  value={profile.answer_bank[key]}
                  onChange={e => set('answer_bank', { ...profile.answer_bank, [key]: e.target.value })}
                  placeholder={placeholder}
                />
              )}
            </div>
          ))}
        </CardContent>
      </Card>

      {/* CV Versions */}
      {cvVersions.length > 0 && (
        <Card>
          <CardHeader><CardTitle>CV Versions</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {cvVersions.map(cv => {
              const key = `${cv.variant}-${cv.version}`
              return (
                <div key={key} className="flex items-center justify-between gap-3 py-1.5 border-b border-zinc-100 last:border-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <Badge variant={cv.variant === 'tr' ? 'warning' : 'info'} className="text-xs shrink-0 capitalize">{cv.variant}</Badge>
                    <span className="text-xs text-zinc-600 truncate">v{cv.version} · {cv.filename}</span>
                    <span className="text-[10px] text-zinc-400 shrink-0">{new Date(cv.created_at).toLocaleDateString()}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {cv.approved
                      ? (
                        <>
                          <span className="text-xs text-emerald-600 flex items-center gap-1"><CheckCircle2 size={12} /> Approved</span>
                          <Button size="sm" variant="ghost" className="h-6 text-xs text-zinc-400" onClick={() => unapproveCv(cv.variant, cv.version)} disabled={approvingCv === key}>
                            {approvingCv === key ? <Loader2 size={10} className="animate-spin" /> : 'Unapprove'}
                          </Button>
                        </>
                      )
                      : (
                        <Button size="sm" variant="outline" className="h-6 text-xs" onClick={() => approveCv(cv.variant, cv.version)} disabled={approvingCv === key}>
                          {approvingCv === key ? <Loader2 size={10} className="animate-spin" /> : 'Approve'}
                        </Button>
                      )
                    }
                  </div>
                </div>
              )
            })}
            <p className="text-[10px] text-zinc-400 mt-1">Approved CV is used for email sends. Global CV is used for non-Turkish companies.</p>
          </CardContent>
        </Card>
      )}

      <div className="flex justify-end pb-8">
        <Button onClick={save} disabled={saving}>
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
          Save Profile
        </Button>
      </div>
    </div>
  )
}
