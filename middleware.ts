import { NextResponse, type NextRequest } from 'next/server'
import { getIronSession, nextProxyCookies } from 'iron-session'
import { sessionOptions, type SessionData } from '@/lib/auth/session'
import { cronSecretValid } from '@/lib/auth/cron-secret'

// Never use request.url / host headers — Railway proxy exposes localhost:8080.
function loginUrl(): string {
  const base = process.env.APP_URL ?? 'http://localhost:3000'
  return base.replace(/\/$/, '') + '/login'
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl

  // ── 1. Public — no auth required ─────────────────────────────────────────
  if (
    pathname === '/' ||
    pathname === '/privacy' ||
    pathname === '/login' ||
    pathname === '/api/auth/login' ||       // POST login — must NOT require session
    pathname === '/api/auth/logout' ||      // POST logout — clears session, no auth needed
    pathname === '/api/health' ||
    pathname === '/api/ping' ||
    pathname === '/api/gmail/callback' ||   // OAuth redirect from Google (state-param validated in handler)
    pathname.startsWith('/_next/') ||
    pathname.startsWith('/favicon')
  ) {
    return NextResponse.next()
  }

  // ── 2. Cron-secret-only paths (no session required) ──────────────────────
  const isCronOnly =
    pathname === '/api/jobs/ingest' ||
    pathname === '/api/jobs/score' ||
    pathname === '/api/applications/send' ||
    pathname.startsWith('/api/cron/') ||
    pathname.startsWith('/api/apply/')

  if (isCronOnly) {
    if (cronSecretValid(request.headers.get('x-cron-secret'))) return NextResponse.next()
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // ── 2b. Internal paths: BOTH cron-secret AND session required ────────────
  if (pathname.startsWith('/api/internal/')) {
    if (!cronSecretValid(request.headers.get('x-cron-secret'))) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    // Also check session
    const intRes = NextResponse.next()
    const intSession = await getIronSession<SessionData>(nextProxyCookies(request, intRes), sessionOptions)
    if (!intSession.authenticated) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    return intRes
  }

  // ── 3. Everything else: session required ─────────────────────────────────
  const response = NextResponse.next()
  const session = await getIronSession<SessionData>(nextProxyCookies(request, response), sessionOptions)

  if (!session.authenticated) {
    if (pathname.startsWith('/api/')) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    return NextResponse.redirect(loginUrl())
  }

  return response
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
