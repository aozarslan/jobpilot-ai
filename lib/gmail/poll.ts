import { google } from 'googleapis'
import type { OAuth2Client } from './tokens'

export async function pollReplies(
  threadIds: string[],
  auth: OAuth2Client,
): Promise<Map<string, { hasReply: boolean; lastMessageDate: Date | null }>> {
  const gmail = google.gmail({ version: 'v1', auth })
  const results = new Map<string, { hasReply: boolean; lastMessageDate: Date | null }>()

  for (const threadId of threadIds) {
    try {
      const thread = await gmail.users.threads.get({ userId: 'me', id: threadId })
      const messages = thread.data.messages ?? []
      const hasReply = messages.length > 1
      const lastMsg = messages[messages.length - 1]
      const dateHeader = lastMsg?.payload?.headers?.find(h => h.name === 'Date')?.value
      const lastMessageDate = dateHeader ? new Date(dateHeader) : null
      results.set(threadId, { hasReply, lastMessageDate })
    } catch {
      results.set(threadId, { hasReply: false, lastMessageDate: null })
    }
  }

  return results
}
