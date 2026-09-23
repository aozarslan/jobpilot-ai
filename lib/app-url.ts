/**
 * Returns the canonical public base URL (no trailing slash).
 * Always use this for absolute redirects and OAuth redirect_uri.
 * Never build redirects from request.url — behind Railway's proxy the
 * host is the internal localhost:8080.
 */
export function appUrl(): string {
  const u = process.env.APP_URL
  if (!u) throw new Error('APP_URL env var is not set')
  return u.replace(/\/$/, '')
}
