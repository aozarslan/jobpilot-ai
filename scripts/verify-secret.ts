/**
 * Verify that the current CRON_SECRET works for apply endpoints and cron routes.
 * Reads secret from environment (via --env-file=.env.local); never prints it.
 *
 * Run: tsx --env-file=.env.local scripts/verify-secret.ts
 */

// Railway uses APP_URL; .env.local may use NEXT_PUBLIC_APP_URL (localhost).
// Fall back to the Railway production URL when running locally.
const RAILWAY_URL = 'https://web-production-bdedc.up.railway.app'
const rawUrl = process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? ''
const APP_URL = (rawUrl && !rawUrl.includes('localhost')) ? rawUrl : RAILWAY_URL
const SECRET = process.env.CRON_SECRET

if (!SECRET) { process.stderr.write('ERROR: CRON_SECRET not set\n'); process.exit(1) }

interface Check {
  label: string
  url: string
  expectStatus: number
}

const checks: Check[] = [
  // Apply endpoints
  { label: 'GET /api/apply/queue',   url: `${APP_URL}/api/apply/queue`,   expectStatus: 200 },
  { label: 'GET /api/apply/cv',      url: `${APP_URL}/api/apply/cv`,      expectStatus: 200 },
  // Cron routes (read-only report)
  { label: 'GET /api/cron/report',   url: `${APP_URL}/api/cron/report`,   expectStatus: 200 },
]

// Also verify that a wrong/missing secret is rejected
const authChecks = [
  { label: 'No secret → 401',        url: `${APP_URL}/api/apply/queue`,   expectStatus: 401, noSecret: true },
  { label: 'Wrong secret → 401',     url: `${APP_URL}/api/apply/queue`,   expectStatus: 401, badSecret: true },
]

async function run(): Promise<void> {
  process.stdout.write(`\nVerifying endpoints at ${APP_URL}\n`)
  process.stdout.write('─'.repeat(55) + '\n')

  let pass = 0, fail = 0

  // Auth sanity checks
  for (const chk of authChecks) {
    const headers: Record<string, string> = {}
    if (!('noSecret' in chk)) {
      headers['x-cron-secret'] = 'wrong-secret-value'
    }
    try {
      const r = await fetch(chk.url, { headers })
      const ok = r.status === chk.expectStatus
      process.stdout.write(`  ${ok ? '✓' : '✗'} ${chk.label}  (got ${r.status})\n`)
      ok ? pass++ : fail++
    } catch (e) {
      process.stdout.write(`  ✗ ${chk.label}  (fetch error: ${e})\n`)
      fail++
    }
  }

  // Real secret checks
  for (const chk of checks) {
    try {
      const r = await fetch(chk.url, {
        headers: { 'x-cron-secret': SECRET! },
      })
      const ok = r.status === chk.expectStatus
      // On 200 also print a brief summary (job count, etc.) but never the secret
      let detail = ''
      if (ok && r.status === 200) {
        const ct = r.headers.get('content-type') ?? ''
        if (ct.includes('application/json')) {
          const body = await r.json().catch(() => null)
          if (body && typeof body === 'object') {
            if (Array.isArray(body.jobs))   detail = `  jobs=${body.jobs.length}`
            else if (body.queue)            detail = `  queue=${JSON.stringify(body.queue).slice(0, 60)}`
            else if (body.total !== undefined) detail = `  total=${body.total}`
            else                            detail = `  keys=${Object.keys(body).slice(0, 5).join(',')}`
          }
        } else if (ct.includes('application/pdf') || ct.includes('application/octet')) {
          const buf = Buffer.from(await r.arrayBuffer())
          detail = `  pdf=${buf.byteLength}b`
        }
      }
      process.stdout.write(`  ${ok ? '✓' : '✗'} ${chk.label}  (${r.status})${detail}\n`)
      ok ? pass++ : fail++
    } catch (e) {
      process.stdout.write(`  ✗ ${chk.label}  (fetch error: ${e})\n`)
      fail++
    }
  }

  process.stdout.write('─'.repeat(55) + '\n')
  process.stdout.write(`  ${pass} passed  ${fail} failed\n\n`)
  process.exit(fail > 0 ? 1 : 0)
}

run().catch(e => { process.stderr.write(`Fatal: ${e}\n`); process.exit(1) })
