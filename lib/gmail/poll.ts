import { google } from 'googleapis'
import { getAuthenticatedClient } from './auth'

export async function pollReplies(
  threadIds: string[],
  accessToken: string,
  refreshToken: string,
  tokenExpiry: Date | null
): Promise<Map<string, { hasReply: boolean; lastMessageDate: Date | null }>> {
  const auth = await getAuthenticatedClient(accessToken, refreshToken, tokenExpiry)
  const gmail = google.gmail({ version: 'v1', auth })

  const results = new Map<string, { hasReply: boolean; lastMessageDate: Date | null }>()

  for (const threadId of threadIds) {
    try {
      const thread = await gmail.users.threads.get({ userId: 'me', id: threadId })
      const messages = thread.data.messages ?? []

      // If thread has more than 1 message, there's a reply
      const hasReply = messages.length > 1

      // Get the date of the last message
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
