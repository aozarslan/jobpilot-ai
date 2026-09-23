/**
 * Constant-time string comparison that works in both Node.js and Edge Runtime.
 * Uses XOR to avoid early-exit timing leaks.
 */
export function cronSecretValid(header: string | null): boolean {
  const secret = process.env.CRON_SECRET
  if (!secret || !header) return false

  // Always compare secret.length chars to avoid length timing leak
  const len = secret.length
  let diff = header.length ^ len  // non-zero if lengths differ
  for (let i = 0; i < len; i++) {
    diff |= (header.charCodeAt(i % header.length) ^ secret.charCodeAt(i))
  }
  return diff === 0
}
