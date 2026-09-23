/**
 * generate-drafts.ts — delete canary draft, generate top-3 drafts, write to desktop
 * Run: railway run --service web npx tsx scripts/generate-drafts.ts
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../lib/db/schema'
import { eq, and, isNull, desc } from 'drizzle-orm'
import { buildProfileText } from '../lib/claude/profile'
import { draftApplication } from '../lib/claude/draft'
import * as fs from 'fs'

// Patch internal hostname → public TCP proxy
const rawUrl = process.env.DATABASE_URL ?? ''
const publicUrl = rawUrl
  .replace('postgres.railway.internal:5432', 'tokaido.proxy.rlwy.net:34299')
  .replace('@postgres.railway.internal', '@tokaido.proxy.rlwy.net:34299')

const client = postgres(publicUrl, { max: 1, ssl: 'require' })
const db = drizzle(client, { schema })

const { jobs, job_scores, applications, profile: profileTable } = schema

// Top 3 queued jobs from 3 different companies (after same-company dedup)
// Sticker Mule SW eng (78, canary=false), Wonderdog (78), Cohere Agentic Platform (72)
const TOP_JOB_IDS = [
  'eb2ef6be-8a77-4ae1-bf59-cdc7da3315e6',  // Sticker Mule: Software engineer (78, clean)
  '17ba8cda-0176-4d5d-ad94-98a4e3e63823',  // Wonderdog: Full-Stack Product Engineer (78)
  'ed2b1286-8f69-4420-be3b-981b8b2ae9be',  // Cohere: Forward Deployed Engineer, Agentic Platform (72)
]

async function main() {
  // ── 1. Delete any existing drafts for these 3 jobs (clean regeneration) ──
  for (const jobId of TOP_JOB_IDS) {
    await db.delete(applications).where(eq(applications.job_id, jobId))
  }
  console.log('Cleared existing drafts for top-3 jobs')

  // ── 2. Load profile ───────────────────────────────────────────────────────
  const [prof] = await db.select().from(profileTable).limit(1)
  if (!prof) throw new Error('No profile found in DB')
  const profileText = buildProfileText(prof)
  console.log(`Profile loaded: ${prof.full_name}`)

  // ── 3. Generate drafts for top-3 queued non-canary jobs ───────────────────
  const output: string[] = [`# JobPilot — Top 3 Draft Applications\n\nGenerated: ${new Date().toISOString()}\n`]

  for (const jobId of TOP_JOB_IDS) {
    const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId))
    if (!job) { console.log(`Job ${jobId} not found, skipping`); continue }

    const [scoreRow] = await db.select({ fit_score: job_scores.fit_score }).from(job_scores).where(eq(job_scores.job_id, jobId))

    console.log(`\nDrafting: ${job.company_name} — ${job.title} (score=${scoreRow?.fit_score ?? '?'})`)

    let result: Awaited<ReturnType<typeof draftApplication>>
    try {
      result = await draftApplication(
        profileText,
        {
          title: job.title,
          company_name: job.company_name,
          location: job.location ?? '',
          description: job.description ?? '',
          apply_url: job.apply_url ?? null,
        },
        job.canary_snippet ?? null
      )
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e)
      console.error(`  Draft failed: ${msg}`)
      output.push(`## ${job.company_name} — ${job.title}\n\n**DRAFT FAILED**: ${msg}\n\n---\n`)
      continue
    }

    // Determine cv_variant
    const cvVariant = (job.company_name ?? '').toLowerCase().includes('turk') ? 'tr' : 'global'

    // Upsert application (delete existing draft if any, then insert fresh)
    const existing = await db.select({ id: applications.id })
      .from(applications)
      .where(and(eq(applications.job_id, jobId), eq(applications.status, 'draft')))
    if (existing.length > 0) {
      await db.delete(applications).where(eq(applications.id, existing[0].id))
    }

    const isCanary = !!job.ai_canary
    const [inserted] = await db.insert(applications).values({
      job_id: jobId,
      cover_letter: result.cover_letter,
      email_body: result.email_body,
      cv_highlights: result.cv_highlights,
      cv_variant: cvVariant,
      // Canary jobs: draft allowed but flagged for manual review
      status: isCanary ? 'review_manually' : 'draft',
    }).returning({ id: applications.id })

    console.log(`  Saved draft: ${inserted.id}  tokens=${result.tokens_used}  cv=${cvVariant}  status=${isCanary ? 'review_manually' : 'draft'}`)

    // Append to file output
    const canaryNote = isCanary ? `\n\n> ⚠ **Canary flagged** (\`${job.canary_snippet}\`) — review before sending. Do NOT include the flagged phrase.` : ''
    output.push([
      `## ${job.company_name} — ${job.title}`,
      `**Fit score:** ${scoreRow?.fit_score ?? '?'}  |  **CV variant:** ${cvVariant}  |  **Language:** ${result.language}  |  **Status:** ${isCanary ? 'review_manually' : 'draft'}  |  **Tokens:** ${result.tokens_used}`,
      `**Apply URL:** ${job.apply_url ?? '(none)'}`,
      `**Draft ID:** ${inserted.id}`,
      canaryNote,
      '',
      `### Cover Letter`,
      result.cover_letter,
      '',
      `### Email Body`,
      result.email_body,
      '',
      `### CV Highlights`,
      result.cv_highlights.map(h => `- ${h}`).join('\n'),
      '',
      '---',
      '',
    ].join('\n'))
  }

  // ── 4. Write to desktop ────────────────────────────────────────────────────
  const outPath = '/Users/you/Desktop/jobpilot_drafts.md'
  fs.writeFileSync(outPath, output.join('\n'), 'utf8')
  console.log(`\nWrote drafts to ${outPath}`)

  await client.end()
  process.exit(0)
}

main().catch(e => { console.error(e); process.exit(1) })
