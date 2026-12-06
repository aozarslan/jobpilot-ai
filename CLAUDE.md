@AGENTS.md

# JobPilot — Project Context

Personal AI job-search assistant for **Ali Özarslan**, software engineer in Istanbul.

## STATUS: MAINTENANCE MODE
Feature development is complete. **Only bug fixes allowed.** Do not add features, refactor for its own sake, or propose speculative improvements.

## Goals
- (1) Remote roles at foreign companies hiring from Turkey (EOR or B2B contractor, paid in USD/EUR)
- (2) Well-paying Turkish tech companies
- Target roles: backend/full-stack, ML/AI engineer, data engineer; junior–mid level (Senior = stretch)

## Stack & Infra
- Next.js 16 App Router + TypeScript
- Drizzle ORM + Railway Postgres
- Supabase was **removed entirely** — do not reference it
- Auth: single-user password (bcrypt hash in `ADMIN_PASSWORD_HASH` env var); signed httpOnly iron-session cookie
- AI: Anthropic — Haiku 4.5 for scoring, Sonnet for drafting. `AI_DAILY_BUDGET_USD=1` (total credit ~$5 — be frugal)
- Hunter.io: **dropped** — stay fully optional, skip silently when key missing
- Hosting: Railway project `jobpilot`. Domain: `https://web-production-bdedc.up.railway.app`
- Migrations run as Railway **pre-deploy command**: `node -e "require('./lib/db/migrate')"` — NO manual migration runs
- Start command: `next start`
- Tests: `npx vitest run` (26 tests in `tests/classify.test.ts`)

## Architecture Overview
```
Daily pipeline:
  cron-ingest (3am)  → POST /api/jobs/ingest        — fetch ATS boards per active company
  cron-score (3:30am) → POST /api/jobs/score         — Haiku batch-score 'new' jobs
  cron-send (*/5min) → POST /api/applications/send  — send max 1 draft email per run

On-demand scoring paths:
  POST /api/cron/batch-score     — submit Anthropic batch (async, check with GET)
  POST /api/cron/sonnet-rescore  — Sonnet re-score top queued jobs
  POST /api/cron/rescue-eligible — rescue skipped jobs that meet gate after rule changes

Queue gate (score/batch-score/sonnet-rescore/rescue-eligible/manual):
  fit_score >= 50 AND eligible_from_turkey IN ('yes', 'likely')

Dashboard:
  Top 10 queued jobs, DISTINCT ON company, ordered by fit_score DESC
  Same-company cooldown handled via status='same_company_hold' (reclassify-queued)

Company cooldown (90 days):
  status IN ('sent','applied_via_ats','replied','interview','review_manually')
  Uses COALESCE(sent_at, created_at)

Eligibility states (job_scores.eligible_from_turkey):
  yes     — explicit EMEA/Turkey/worldwide/EOR language in the posting
  likely  — standalone Remote AND company.hires_emea=true (verify before applying)
  unclear — not determinable from text
  no      — region-restricted (US-only, LATAM, onsite non-Turkey, etc.)

EMEA evidence (companies.hires_emea, companies.hires_emea_evidence):
  Populated by POST /api/cron/scan-company-emea — scans ATS boards for EMEA signals
```

## Key Files
- `lib/jobs/classify.ts` — pre-filter (ENGINEERING_RE, NON_ENG_RE, GEO_TITLE_RE), classifyRemoteEligibility
- `lib/claude/score.ts` — buildScorePrompt, scoreJob (Haiku), 5-band rubric
- `app/api/jobs/score/route.ts` — online scorer
- `app/api/cron/batch-score/route.ts` — async Anthropic batch scorer
- `app/api/cron/sonnet-rescore/route.ts` — Sonnet quality pass on top queued jobs
- `app/api/cron/rescue-eligible/route.ts` — re-queue stuck eligible/scored jobs
- `app/api/cron/reclassify-queued/route.ts` — enforce cooldown + pre-filter on queued jobs
- `app/api/cron/scan-company-emea/route.ts` — update hires_emea evidence per company
- `app/api/cron/report/route.ts` — diagnostic snapshot (queue, score distribution, top eligible)
- `app/(app)/dashboard/page.tsx` — main UI (top 10 queue, today counters, follow-ups)
- `app/(app)/applied/page.tsx` — application history with status dropdown
- `app/(app)/jobs/add/page.tsx` — manual add with LinkedIn/Kariyer.net paste-to-extract
- `lib/gmail/send.ts` — email send with CV attachment
- `lib/db/schema.ts` — Drizzle schema (jobs, job_scores, companies, applications, profile, preferences, cv_versions, logs)

## Gmail OAuth
- Scopes: exactly `gmail.send` + `gmail.readonly`
- Flow: `/api/gmail/connect` → Google → `/api/gmail/callback`, state cookie SameSite=Lax
- All absolute URLs built from server-side `APP_URL` env var — **NEVER from `request.url`** (Railway's internal host is `localhost:8080`)
- Gmail IS connected; test email was sent

## CV Storage
- `cv_versions` table in Postgres (bytea column)
- Variants: `tr` = designed PDF (approved=true), `global` = ATS-friendly single-column PDF (approved=false until reviewed)
- Turkish companies / Turkish-language postings → `tr`; everything else → `global`
- Fallback in `lib/gmail/send.ts`: if no DB entry, uses `cv/Ali_Ozarslan_CV_.pdf` filesystem fallback

## Cron Services (Railway)
All use `curlimages/curl`, restart policy Never, vars `APP_URL` + `CRON_SECRET=${{web.CRON_SECRET}}`:
- `cron-ingest` — `0 3 * * *` → POST `/api/jobs/ingest`
- `cron-score`  — `30 3 * * *` → POST `/api/jobs/score`
- `cron-send`   — `*/5 * * * *` → POST `/api/applications/send` (max 1 email/run, 20/day, 2–8 min spacing, 1 per company per 30 days)
- `cron-poll`   — `0 */4 * * *` → GET `/api/cron/poll-replies`

## Send Guard Rules
- **`SENDING_ENABLED` must be `false`** until Ali explicitly says otherwise
- Do NOT send any emails without explicit approval
- Ask before any real email send

## Middleware Route Categories
- **Public**: `/`, `/privacy`, `/login`, login/logout API, `/api/health`, `/api/ping`, `/api/gmail/callback`, `/_next/*`, `/favicon*`
- **Cron-secret only** (`x-cron-secret` header, constant-time compare): `/api/jobs/ingest`, `/api/jobs/score`, `/api/applications/send`, `/api/cron/*`, `/api/apply/*`
- **Session + cron secret**: `/api/internal/*`
- **Session required**: everything else

## Pre-filter Logic (`lib/jobs/classify.ts`)
Jobs pass if ALL:
1. `remote_eligible` is not explicitly `false`
2. Engineering title (ENGINEERING_RE matches)
3. Not excluded roles (NON_ENG_RE): includes DevRel, design engineer, AI tutor, RLHF trainer, annotation, forward-deployed
4. Not too senior: no Staff/Principal/Lead/Head of/Director/VP/Manager/Chief/Architect
5. Not geo-restricted title (GEO_TITLE_RE): US/UK/Germany/France/Colombia/Brazil/Mexico/Argentina/Chile/India-only
6. Posted within last 30 days (if date exists)

Eligibility: Istanbul/Turkey onsite or hybrid → eligible; standalone "Remote" → `null` (unclear); single-country remote outside Turkey, US-only, North America/Americas/LATAM/APAC-only → NOT eligible.

## Waiting & Deploys
- **No fixed `sleep` >10 s** — use polling loops (max 5 min, 10-s interval) or background tasks
- **Test locally first** when DB access isn't needed; for DB-dependent checks, call the Railway app via public URL + `CRON_SECRET`
- **One deploy per task** — batch all changes for a step, then single `railway up --service web`
- **Poll after deploy**: loop `railway status` until the service shows ACTIVE before calling any endpoint
- **Re-score/re-draft after schema changes**: migration runs on deploy; wait for ACTIVE before hitting score/draft endpoints

## Hard Rules
- **Never read, cat or print `.env.local`** or Railway variable values
- **Never inline secret values** (CRON_SECRET, API keys, tokens) in any shell command, curl call, or log output. Use `railway run -- <cmd>` to inject env from Railway, or scripts that load `.env.local` themselves (e.g. `tsx --env-file=.env.local scripts/foo.ts`). If verification requires a cron-secret header, write a one-off script instead of a bare curl command.
- **SENDING_ENABLED stays false** until Ali says otherwise
- Drafts/CVs use only facts from the designed CV — never invent experience, numbers, dates or employment-type labels
- Batch Railway deploys/vars/cron config changes; ask before deleting services or data
- Commit after each completed step; **do NOT push** unless asked
- **MAINTENANCE MODE**: no new features — bug fixes only

## Data State (as of 2026-09-25)
~12,400 jobs total, 389 skipped, 1 queued (Canonical score=62), ~209 companies (active).
Queue gate: fit_score >= 50 AND eligible IN (yes, likely), top 10 one-per-company.
Total Anthropic spend to date: ~$0.149 of $5 credit.

## Apply Assistant (local tool)
- `npm run apply` — runs `scripts/apply.ts` with tsx
- Talks to Railway API using CRON_SECRET from .env.local
- Persistent browser profile: `.apply-profile/` (gitignored)
- Screenshots: `apply-screenshots/` (gitignored)
- New endpoints: GET /api/apply/queue, GET /api/apply/cv, POST /api/apply/mark-applied, PATCH /api/apply/answer-bank
- DB: applications.ats_form_data jsonb (migration 0012)
- Hard rules: never submit, never solve CAPTCHA, always headed
- Middleware: /api/apply/* uses cron-secret-only auth

## Scripts
- `tsx --env-file=.env.local scripts/generate-cv-global.ts` — regenerate global ATS PDF, store in DB (unapproved)
- `tsx --env-file=.env.local scripts/fix-company-names.ts` — fix garbled company names + backfill company_id
- `tsx --env-file=.env.local scripts/reclassify-backfill.ts` — reclassify remote_eligible + full stats
- `tsx --env-file=.env.local scripts/turkish-stats.ts` — report Turkish-company jobs passing pre-filter
- `tsx --env-file=.env.local scripts/store-cv-tr.ts` — store TR CV in DB
- `tsx --env-file=.env.local scripts/seed-profile.ts` — seed profile from designed CV data
- `tsx --env-file=.env.local scripts/seed-answer-bank.ts` — seed default answer bank entries (idempotent)
