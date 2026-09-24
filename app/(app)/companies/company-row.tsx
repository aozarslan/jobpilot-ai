'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { formatDistanceToNow } from 'date-fns'

interface Props {
  id: string
  name: string
  careersUrl: string | null
  inferred: boolean
  country: string | null
  isTurkish: boolean
  lastCheckedAt: Date | null
}

export default function CompanyRow({ id, name, careersUrl, inferred, country, isTurkish, lastCheckedAt }: Props) {
  const router = useRouter()
  const [checking, setChecking] = useState(false)
  const [checkedAt, setCheckedAt] = useState<Date | null>(lastCheckedAt)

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

  return (
    <tr className="border-b border-zinc-100 hover:bg-zinc-50">
      <td className="px-4 py-3 text-sm font-medium text-zinc-900 max-w-[180px] truncate">
        {name}
      </td>
      <td className="px-4 py-3 text-xs text-zinc-500">
        {isTurkish ? 'TR' : (country ?? '—')}
      </td>
      <td className="px-4 py-3 text-sm max-w-[300px]">
        {careersUrl ? (
          <a
            href={careersUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-600 hover:underline truncate block"
          >
            {careersUrl}
            {inferred && <span className="ml-1 text-xs text-zinc-400">(inferred)</span>}
          </a>
        ) : (
          <span className="text-zinc-400">—</span>
        )}
      </td>
      <td className="px-4 py-3 text-xs text-zinc-500 whitespace-nowrap">
        {checkedAt
          ? formatDistanceToNow(checkedAt, { addSuffix: true })
          : <span className="text-amber-600">never</span>}
      </td>
      <td className="px-4 py-3">
        <button
          onClick={handleCheck}
          disabled={checking}
          className="px-3 py-1 text-xs rounded bg-zinc-100 hover:bg-zinc-200 text-zinc-700 disabled:opacity-50 transition-colors"
        >
          {checking ? 'Saving…' : 'Checked'}
        </button>
      </td>
    </tr>
  )
}
