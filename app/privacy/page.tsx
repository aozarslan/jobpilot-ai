import Link from 'next/link'

export default function PrivacyPage() {
  return (
    <main className="min-h-screen bg-zinc-50 px-6 py-12">
      <div className="max-w-2xl mx-auto space-y-8">
        <div>
          <Link href="/" className="text-xs text-zinc-400 hover:text-zinc-600">← Back</Link>
          <h1 className="mt-4 text-xl font-bold text-zinc-900">Privacy Policy</h1>
          <p className="mt-1 text-xs text-zinc-400">Last updated: June 2025</p>
        </div>

        <div className="space-y-6 text-sm text-zinc-700 leading-relaxed">
          <section className="space-y-2">
            <h2 className="font-semibold text-zinc-900">Who runs this</h2>
            <p>
              JobPilot is a private, single-user tool operated exclusively by its owner,{' '}
              <strong>Ali Özarslan</strong> (<a href="mailto:you@example.com" className="underline underline-offset-2">you@example.com</a>).
              It is not a public service and has no other users.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="font-semibold text-zinc-900">Google OAuth &amp; Gmail access</h2>
            <p>
              JobPilot uses Google OAuth to access the owner's own Gmail account. Two scopes are requested:
            </p>
            <ul className="list-disc list-inside space-y-1 ml-2 text-zinc-600">
              <li><strong>gmail.send</strong> — to send job application emails that the owner explicitly reviews and approves before sending.</li>
              <li><strong>gmail.readonly</strong> — to detect replies to those sent emails so the owner can track the application status.</li>
            </ul>
            <p>No other Gmail data is accessed or read.</p>
          </section>

          <section className="space-y-2">
            <h2 className="font-semibold text-zinc-900">How Gmail data is used</h2>
            <p>
              Gmail data (sent email IDs, thread IDs, reply timestamps) is used solely to track the status of job applications
              initiated by the owner. It is stored in the app's private database, which only the owner can access.
            </p>
            <p>
              Gmail data is <strong>never</strong> sold, shared with third parties, used for advertising, or used to train
              AI or machine learning models.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="font-semibold text-zinc-900">Google API Services User Data Policy</h2>
            <p>
              JobPilot's use of information received from Google APIs adheres to the{' '}
              <a
                href="https://developers.google.com/terms/api-services-user-data-policy"
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2"
              >
                Google API Services User Data Policy
              </a>
              , including the Limited Use requirements.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="font-semibold text-zinc-900">Revoking access &amp; data deletion</h2>
            <p>
              Google account access can be revoked at any time at{' '}
              <a
                href="https://myaccount.google.com/permissions"
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2"
              >
                myaccount.google.com/permissions
              </a>.
            </p>
            <p>
              To request deletion of any stored data, contact{' '}
              <a href="mailto:you@example.com" className="underline underline-offset-2">you@example.com</a>.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="font-semibold text-zinc-900">Contact</h2>
            <p>
              <a href="mailto:you@example.com" className="underline underline-offset-2">you@example.com</a>
            </p>
          </section>
        </div>
      </div>
    </main>
  )
}
