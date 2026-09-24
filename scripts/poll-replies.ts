/**
 * poll-replies.ts — check sent threads for replies, update application status
 * Run: railway run --service web npx tsx scripts/poll-replies.ts
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../lib/db/schema'
import { eq } from 'drizzle-orm'
import { pollReplies } from '../lib/gmail/poll'
import { getOAuthClient } from '../lib/gmail/auth'

const rawUrl = process.env.DATABASE_URL ?? ''
const publicUrl = rawUrl
  .replace('postgres.railway.internal:5432', 'tokaido.proxy.rlwy.net:34299')
  .replace('@postgres.railway.internal', '@tokaido.proxy.rlwy.net:34299')
const client = postgres(publicUrl, { max: 1, ssl: 'require' })
const db = drizzle(client, { schema })
const { applications, preferences } = schema

async function main() {
  const [prefs] = await db.select({
    gmail_access_token:  preferences.gmail_access_token,
    gmail_refresh_token: preferences.gmail_refresh_token,
    gmail_token_expiry:  preferences.gmail_token_expiry,
  }).from(preferences).limit(1)

  if (!prefs?.gmail_access_token) {
    console.log('Gmail not connected')
    await client.end()
    process.exit(0)
  }

  const appRows = await db.select({
    id:              applications.id,
    gmail_thread_id: applications.gmail_thread_id,
    sent_at:         applications.sent_at,
    status:          applications.status,
  }).from(applications).where(eq(applications.status, 'sent'))

  const apps = appRows.filter(a => a.gmail_thread_id !== null)
  console.log(`\nPolling ${apps.length} sent thread(s)...`)

  if (!apps.length) { await client.end(); process.exit(0) }

  // Build auth client directly (script doesn't go through the token refresh middleware)
  const auth = getOAuthClient()
  auth.setCredentials({
    access_token:  prefs.gmail_access_token!,
    refresh_token: prefs.gmail_refresh_token!,
    expiry_date:   prefs.gmail_token_expiry ? new Date(prefs.gmail_token_expiry).getTime() : undefined,
  })

  const results = await pollReplies(apps.map(a => a.gmail_thread_id!), auth)

  let updated = 0
  for (const app of apps) {
    const r = results.get(app.gmail_thread_id!)
    if (r?.hasReply) {
      await db.update(applications).set({
        status: 'replied',
        last_reply_at: r.lastMessageDate ?? new Date(),
      }).where(eq(applications.id, app.id))
      updated++
      console.log(`  ✓ REPLY received on thread ${app.gmail_thread_id}`)
    } else {
      console.log(`  – No reply yet on thread ${app.gmail_thread_id}`)
    }
  }

  console.log(`\nUpdated: ${updated} / ${apps.length}`)
  await client.end()
  process.exit(0)
}

main().catch(e => { console.error(e); process.exit(1) })
