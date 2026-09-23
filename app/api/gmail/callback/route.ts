import { exchangeCodeForTokens, getOAuthClient } from '@/lib/gmail/auth'
import { appUrl } from '@/lib/app-url'
import { db } from '@/lib/db'
import { preferences } from '@/lib/db/schema'
import { eq } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { google } from 'googleapis'

function settingsRedirect(qs: string): NextResponse {
  return NextResponse.redirect(`${appUrl()}/settings?${qs}`)
}

function clearStateCookie(response: NextResponse): void {
  // Delete the state cookie regardless of outcome
  response.cookies.set('gmail_oauth_state', '', {
    httpOnly: true,
    secure:   process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path:     '/',
    maxAge:   0,
  })
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url)
  const code          = searchParams.get('code')
  const error         = searchParams.get('error')
  const returnedState = searchParams.get('state')

  if (error || !code) {
    const res = settingsRedirect('gmail=error')
    clearStateCookie(res)
    return res
  }

  // ── CSRF state validation ─────────────────────────────────────────────────
  const expectedState = req.cookies.get('gmail_oauth_state')?.value ?? null
  const cookiePresent = expectedState !== null
  const stateMatches  = cookiePresent && returnedState === expectedState

  console.log(`[gmail/callback] state cookie present: ${cookiePresent}, state matches: ${stateMatches}`)

  if (!stateMatches) {
    const res = settingsRedirect('gmail=error&reason=state_mismatch')
    clearStateCookie(res)
    return res
  }

  // Clear state cookie before any further processing
  const tokens = await exchangeCodeForTokens(code)

  // Get user email
  const oauth2Client = getOAuthClient()
  oauth2Client.setCredentials(tokens)
  const oauth2 = google.oauth2({ version: 'v2', auth: oauth2Client })
  const { data: userInfo } = await oauth2.userinfo.get()

  // Store tokens — single-user app: update the first preferences row
  const rows = await db.select({ id: preferences.id }).from(preferences).limit(1)

  if (rows[0]) {
    await db.update(preferences).set({
      gmail_access_token:  tokens.access_token,
      gmail_refresh_token: tokens.refresh_token,
      gmail_token_expiry:  tokens.expiry_date ? new Date(tokens.expiry_date) : null,
      gmail_email:         userInfo.email,
      updated_at:          new Date(),
    }).where(eq(preferences.id, rows[0].id))
  } else {
    await db.insert(preferences).values({
      gmail_access_token:  tokens.access_token,
      gmail_refresh_token: tokens.refresh_token,
      gmail_token_expiry:  tokens.expiry_date ? new Date(tokens.expiry_date) : null,
      gmail_email:         userInfo.email,
      updated_at:          new Date(),
    })
  }

  console.log(`[gmail/callback] tokens stored for ${userInfo.email ?? 'unknown'}`)
  const res = settingsRedirect('gmail=connected')
  clearStateCookie(res)
  return res
}
