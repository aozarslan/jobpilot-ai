import Link from 'next/link'

export default function Home() {
  return (
    <main className="min-h-screen flex flex-col items-center justify-center bg-zinc-50 px-6">
      <div className="max-w-sm w-full text-center space-y-6">
        <div className="space-y-2">
          <h1 className="text-2xl font-bold text-zinc-900">JobPilot</h1>
          <p className="text-sm text-zinc-500">Personal job application assistant, single user.</p>
        </div>
        <Link
          href="/login"
          className="block w-full rounded-lg bg-zinc-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-zinc-700 transition-colors"
        >
          Login
        </Link>
        <Link href="/privacy" className="text-xs text-zinc-400 hover:text-zinc-600 underline underline-offset-2">
          Privacy Policy
        </Link>
      </div>
    </main>
  )
}
