/**
 * rescore-top20.ts — rescore last 20 scored jobs, print before/after table
 * Run: railway run --service web npx tsx scripts/rescore-top20.ts
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../lib/db/schema'
import { eq, inArray, desc } from 'drizzle-orm'
import { buildProfileText } from '../lib/claude/profile'
import { scoreJob } from '../lib/claude/score'

const rawUrl = process.env.DATABASE_URL ?? ''
const publicUrl = rawUrl
  .replace('postgres.railway.internal:5432', 'tokaido.proxy.rlwy.net:34299')
  .replace('@postgres.railway.internal', '@tokaido.proxy.rlwy.net:34299')

const client = postgres(publicUrl, { max: 1, ssl: 'require' })
const db = drizzle(client, { schema })
const { jobs, job_scores, profile: profileTable, preferences } = schema

async function main() {
  const [prof] = await db.select().from(profileTable).limit(1)
  if (!prof) throw new Error('No profile')
  const profileText = buildProfileText(prof)

  const [prefsRow] = await db.select({ blacklisted_companies: preferences.blacklisted_companies }).from(preferences).limit(1)
  const blacklist: string[] = prefsRow?.blacklisted_companies ?? []

  const recentScores = await db
    .select({ job_id: job_scores.job_id, old_fit_score: job_scores.fit_score, old_eligible: job_scores.eligible_from_turkey, old_seniority: job_scores.seniority_match })
    .from(job_scores).orderBy(desc(job_scores.scored_at)).limit(20)

  const jobIds = recentScores.map(s => s.job_id!).filter(Boolean)
  const jobRows = await db.select().from(jobs).where(inArray(jobs.id, jobIds))
  const jobMap = new Map(jobRows.map(j => [j.id, j]))
  const oldMap = new Map(recentScores.map(s => [s.job_id!, s]))

  console.log('\n══ (b) RESCORE — before/after ══')
  console.log(`${'Company'.padEnd(26)} ${'Title'.padEnd(38)} ${'Before'.padStart(6)} ${'After'.padStart(6)} ${'Delta'.padStart(6)}  Status`)
  console.log('─'.repeat(110))

  let totalTokens = 0

  for (const jobId of jobIds) {
    const job = jobMap.get(jobId)
    if (!job) continue
    if (blacklist.some(b => job.company_name.toLowerCase().includes(b.toLowerCase()))) continue

    const old = oldMap.get(jobId)!
    let newScore: number | null = null
    let newStatus = ''
    let note = ''

    try {
      const result = await scoreJob(profileText, {
        ...job,
        location:    job.location    ?? '',
        description: job.description ?? '',
      })
      totalTokens += result.tokens_used
      newScore = result.fit_score

      if (result.ai_canary) {
        await db.update(jobs).set({ ai_canary: result.ai_canary, canary_snippet: result.canary_snippet }).where(eq(jobs.id, jobId))
        note = ' ⚠canary'
      }

      await db.update(job_scores).set({
        fit_score: result.fit_score, eligible_from_turkey: result.eligible_from_turkey,
        seniority_match: result.seniority_match, matching_skills: result.matching_skills,
        missing_skills: result.missing_skills, red_flags: result.red_flags,
        reason: result.reason, tokens_used: result.tokens_used, scored_at: new Date(),
      }).where(eq(job_scores.job_id, jobId))

      const shouldQueue = result.fit_score >= 65 && result.eligible_from_turkey !== 'no'
      newStatus = shouldQueue ? 'queued' : 'skipped'
      await db.update(jobs).set({ status: newStatus }).where(eq(jobs.id, jobId))
    } catch (e: unknown) {
      note = ` ERR:${(e as Error).message?.slice(0, 30)}`
    }

    const before = old.old_fit_score ?? 0
    const after  = newScore ?? before
    const delta  = after - before
    const deltaStr = delta > 0 ? `+${delta}` : `${delta}`
    console.log(`${job.company_name.slice(0,26).padEnd(26)} ${job.title.slice(0,38).padEnd(38)} ${String(before).padStart(6)} ${String(after).padStart(6)} ${deltaStr.padStart(6)}  ${newStatus}${note}`)
  }

  console.log(`\nTotal tokens used: ${totalTokens}`)
  await client.end()
  process.exit(0)
}

main().catch(e => { console.error(e); process.exit(1) })
