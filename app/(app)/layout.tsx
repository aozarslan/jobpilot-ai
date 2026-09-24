import Link from 'next/link'
import {
  LayoutDashboard,
  User,
  Briefcase,
  BarChart3,
  Settings,
  LogOut,
  Building2,
} from 'lucide-react'
import { db } from '@/lib/db'
import { preferences } from '@/lib/db/schema'

const nav = [
  { href: '/dashboard',  label: 'Dashboard',  icon: LayoutDashboard },
  { href: '/jobs',       label: 'Jobs',       icon: Briefcase },
  { href: '/companies',  label: 'Companies',  icon: Building2 },
  { href: '/profile',    label: 'Profile',    icon: User },
  { href: '/stats',      label: 'Stats',      icon: BarChart3 },
  { href: '/settings',   label: 'Settings',   icon: Settings },
]

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Check banners
  const aiEnabled = Boolean(process.env.ANTHROPIC_API_KEY)

  let gmailMissing = false
  try {
    const rows = await db
      .select({ gmail_access_token: preferences.gmail_access_token, gmail_token_expiry: preferences.gmail_token_expiry })
      .from(preferences)
      .limit(1)
    const p = rows[0]
    if (!p?.gmail_access_token) {
      gmailMissing = true
    } else if (p.gmail_token_expiry && new Date(p.gmail_token_expiry) < new Date()) {
      gmailMissing = true
    }
  } catch {
    // DB not ready yet — don't block render
  }

  return (
    <div className="flex min-h-screen flex-col">
      {/* Banners */}
      {!aiEnabled && (
        <div className="bg-amber-50 border-b border-amber-200 px-4 py-2 text-xs text-amber-800 text-center">
          AI disabled — add <code className="font-mono bg-amber-100 px-1 rounded">ANTHROPIC_API_KEY</code> to enable scoring and drafting.
        </div>
      )}
      {gmailMissing && (
        <div className="bg-red-50 border-b border-red-200 px-4 py-2 text-xs text-red-800 text-center">
          Gmail not connected — emails will not send.{' '}
          <a href="/api/gmail/connect" className="underline font-medium">Reconnect Gmail →</a>
        </div>
      )}

      <div className="flex flex-1">
        {/* Sidebar */}
        <aside className="w-56 shrink-0 border-r border-zinc-200 bg-white flex flex-col">
          <div className="px-5 py-5 border-b border-zinc-100">
            <span className="font-bold text-base tracking-tight">JobPilot</span>
          </div>
          <nav className="flex-1 px-3 py-4 space-y-0.5">
            {nav.map(({ href, label, icon: Icon }) => (
              <Link
                key={href}
                href={href}
                className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900 transition-colors"
              >
                <Icon size={16} />
                {label}
              </Link>
            ))}
          </nav>
          <div className="px-3 py-4 border-t border-zinc-100">
            <form action="/api/auth/logout" method="POST">
              <button
                type="submit"
                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-zinc-500 hover:bg-zinc-50 hover:text-zinc-800 transition-colors"
              >
                <LogOut size={16} />
                Sign out
              </button>
            </form>
          </div>
        </aside>

        {/* Main content */}
        <main className="flex-1 overflow-auto">
          {children}
        </main>
      </div>
    </div>
  )
}
