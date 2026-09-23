import { getAuthUrl } from '@/lib/gmail/auth'
import { appUrl } from '@/lib/app-url'
import { NextResponse } from 'next/server'
import { randomUUID } from 'crypto'

// GET /api/gmail/connect
// Generates a CSRF state token, stores it in an httpOnly SameSite=Lax cookie,
// then redirects to Google's OAuth consent page.
// SameSite=Lax (NOT Strict): Strict cookies are NOT sent on the cross-site
// redirect back from Google, so the cookie would be missing in the callback.
export async function GET() {
  const state = randomUUID()

  const redirectTo = getAuthUrl(state)

  const response = NextResponse.redirect(redirectTo)
  response.cookies.set('gmail_oauth_state', state, {
    httpOnly: true,
    secure:   process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path:     '/',
    maxAge:   600,  // 10 minutes — long enough for consent, short enough to limit replay
  })

  console.log(`[gmail/connect] state cookie set, redirecting to Google (base: ${appUrl()})`)
  return response
}
