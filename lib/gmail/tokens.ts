/**
 * lib/gmail/tokens.ts — token lifecycle management
 *
 * getReadyGmailClient():
 *   - Refreshes the access token if expired or within 5 min of expiry
 *   - Saves new credentials to DB after a successful refresh
 *   - Throws GmailDisconnectedError on invalid_grant (revoked) → clears
 *     the access token so the "Reconnect Gmail" banner appears
 *
 * Callers (send route, poll route) catch GmailDisconnectedError and
 * return { ok: true, skipped: true, reason: 'token_revoked' }.
 */

import { db } from '@/lib/db'
import { preferences } from '@/lib/db/schema'
import { eq } from 'drizzle-orm'
import { getOAuthClient } from './auth'

export type OAuth2Client = ReturnType<typeof getOAuthClient>

const REFRESH_BUFFER_MS = 5 * 60 * 1000  // refresh if expiry < 5 min away

export class GmailDisconnectedError extends Error {
  constructor(reason: string) {
    super(`Gmail disconnected: ${reason}`)
    this.name = 'GmailDisconnectedError'
  }
}

export interface GmailCredentials {
  prefsId:      string
  accessToken:  string
  refreshToken: string
  tokenExpiry:  Date | null
  gmailEmail:   string | null
}

/** Load Gmail credentials from DB. Returns null if not connected. */
export async function loadGmailPrefs(): Promise<GmailCredentials | null> {
  const rows = await db.select({
    id:                  preferences.id,
    gmail_access_token:  preferences.gmail_access_token,
    gmail_refresh_token: preferences.gmail_refresh_token,
    gmail_token_expiry:  preferences.gmail_token_expiry,
    gmail_email:         preferences.gmail_email,
  }).from(preferences).limit(1)

  const p = rows[0]
  if (!p?.gmail_access_token || !p?.gmail_refresh_token) return null

  return {
    prefsId:      p.id,
    accessToken:  p.gmail_access_token,
    refreshToken: p.gmail_refresh_token,
    tokenExpiry:  p.gmail_token_expiry ? new Date(p.gmail_token_expiry) : null,
    gmailEmail:   p.gmail_email ?? null,
  }
}

/**
 * Returns an authenticated OAuth2 client ready for API calls.
 * Refreshes + saves to DB automatically when the token is stale.
 * Throws GmailDisconnectedError on invalid_grant — clears access token in DB
 * so the layout banner shows "Reconnect Gmail".
 */
export async function getReadyGmailClient(creds: GmailCredentials): Promise<OAuth2Client> {
  const oauth2Client = getOAuthClient()

  const needsRefresh = !creds.tokenExpiry ||
    creds.tokenExpiry.getTime() - Date.now() < REFRESH_BUFFER_MS

  if (needsRefresh) {
    // Set only the refresh token — googleapis will request a new access token
    oauth2Client.setCredentials({ refresh_token: creds.refreshToken })

    try {
      const { credentials } = await oauth2Client.refreshAccessToken()

      if (!credentials.access_token) throw new Error('Refresh returned no access_token')

      const newExpiry = credentials.expiry_date ? new Date(credentials.expiry_date) : null

      // Save new access token (and refresh token if Google rotated it)
      await db.update(preferences)
        .set({
          gmail_access_token: credentials.access_token,
          gmail_token_expiry: newExpiry,
          ...(credentials.refresh_token ? { gmail_refresh_token: credentials.refresh_token } : {}),
          updated_at: new Date(),
        })
        .where(eq(preferences.id, creds.prefsId))

      // Set full credentials on client (keep old refresh_token if Google didn't rotate it)
      oauth2Client.setCredentials({
        access_token:  credentials.access_token,
        refresh_token: credentials.refresh_token ?? creds.refreshToken,
        expiry_date:   credentials.expiry_date,
      })

      console.log(`[gmail/tokens] access token refreshed, new expiry: ${newExpiry?.toISOString()}`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const googleError = (err as any)?.response?.data?.error as string | undefined
      const isRevoked =
        googleError === 'invalid_grant' ||
        /invalid_grant|token.*revoked/i.test(msg)

      if (isRevoked) {
        // Clear access token → layout will show "Reconnect Gmail" banner
        await db.update(preferences)
          .set({ gmail_access_token: null, gmail_token_expiry: null })
          .where(eq(preferences.id, creds.prefsId))
        throw new GmailDisconnectedError(googleError ?? msg)
      }

      // Non-revocation error (network timeout, etc.) — re-throw; caller wraps in try/catch
      throw err
    }
  } else {
    // Token still valid — just set credentials
    oauth2Client.setCredentials({
      access_token:  creds.accessToken,
      refresh_token: creds.refreshToken,
      expiry_date:   creds.tokenExpiry?.getTime(),
    })
  }

  return oauth2Client
}
