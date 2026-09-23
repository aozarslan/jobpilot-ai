import { google } from 'googleapis'
import { getAuthenticatedClient } from './auth'
import { db } from '@/lib/db'
import { cv_versions } from '@/lib/db/schema'
import { eq, desc } from 'drizzle-orm'
import * as fs from 'fs'
import * as path from 'path'

interface SendEmailOptions {
  to: string
  subject: string
  body: string
  accessToken: string
  refreshToken: string
  tokenExpiry: Date | null
  cvVariant?: 'tr' | 'global'
}

/** Load the approved CV PDF for the given variant from cv_versions table.
 *  Falls back to the filesystem PDF if nothing is in the DB yet. */
async function loadCvPdf(variant: 'tr' | 'global'): Promise<{ data: Buffer; filename: string }> {
  const rows = await db
    .select({ pdf_data: cv_versions.pdf_data, filename: cv_versions.filename })
    .from(cv_versions)
    .where(eq(cv_versions.variant, variant))
    .orderBy(desc(cv_versions.version))
    .limit(1)

  if (rows[0]) {
    return { data: rows[0].pdf_data as Buffer, filename: rows[0].filename }
  }

  // Filesystem fallback (used before cv_versions are populated)
  const fallbackPath = path.join(process.cwd(), 'cv', 'Ali_Ozarslan_CV_.pdf')
  if (fs.existsSync(fallbackPath)) {
    return { data: fs.readFileSync(fallbackPath), filename: 'Ali_Ozarslan_CV.pdf' }
  }

  throw new Error(`No CV found for variant '${variant}' and no fallback file at cv/Ali_Ozarslan_CV_.pdf`)
}

export async function sendEmail(opts: SendEmailOptions): Promise<{ threadId: string; messageId: string }> {
  const auth = await getAuthenticatedClient(opts.accessToken, opts.refreshToken, opts.tokenExpiry)
  const gmail = google.gmail({ version: 'v1', auth })

  const variant = opts.cvVariant ?? 'global'
  const { data: cvBuffer, filename: cvFilename } = await loadCvPdf(variant)
  const cvBase64 = cvBuffer.toString('base64')

  const boundary = `boundary_${Date.now()}`
  const footer = '\n\n---\nIf this isn\'t relevant, just let me know and I won\'t follow up.'

  const rawEmail = [
    `MIME-Version: 1.0`,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    `To: ${opts.to}`,
    `Subject: ${opts.subject}`,
    ``,
    `--${boundary}`,
    `Content-Type: text/plain; charset="UTF-8"`,
    ``,
    opts.body + footer,
    ``,
    `--${boundary}`,
    `Content-Type: application/pdf; name="${cvFilename}"`,
    `Content-Disposition: attachment; filename="${cvFilename}"`,
    `Content-Transfer-Encoding: base64`,
    ``,
    cvBase64,
    ``,
    `--${boundary}--`,
  ].join('\r\n')

  const encodedEmail = Buffer.from(rawEmail).toString('base64url')

  const res = await gmail.users.messages.send({
    userId: 'me',
    requestBody: { raw: encodedEmail },
  })

  return {
    threadId: res.data.threadId ?? '',
    messageId: res.data.id ?? '',
  }
}
