@AGENTS.md

# JobPilot — Project Context

Personal AI job-search assistant for **Ali Özarslan**, software engineer in Istanbul.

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
- **Cron-secret only** (`x-cron-secret` header, constant-time compare): `/api/jobs/ingest`, `/api/jobs/score`, `/api/applications/send`, `/api/cron/*`
- **Session + cron secret**: `/api/internal/*`
- **Session required**: everything else

## Pre-filter Logic (`lib/jobs/classify.ts`)
Jobs pass if ALL:
1. `remote_eligible` is not explicitly `false`
2. Engineering title (ENGINEERING_RE matches)
3. Not excluded roles (NON_ENG_RE)
4. Not too senior: no Staff/Principal/Lead/Head of/Director/VP/Manager/Chief/Architect
5. Posted within last 30 days (if date exists)

Eligibility: Istanbul/Turkey onsite or hybrid → eligible; standalone "Remote" → eligible; single-country remote outside Turkey, US-only, North America/Americas/LATAM/APAC-only → NOT eligible.

## Waiting & Deploys
- **No fixed `sleep` >10 s** — use polling loops (max 5 min, 10-s interval) or background tasks
- **Test locally first** when DB access isn't needed; for DB-dependent checks, call the Railway app via public URL + `CRON_SECRET`
- **One deploy per task** — batch all changes for a step, then single `railway up --service web`
- **Poll after deploy**: loop `railway status` until the service shows ACTIVE before calling any endpoint
- **Re-score/re-draft after schema changes**: migration runs on deploy; wait for ACTIVE before hitting score/draft endpoints

## Hard Rules
- **Never read, cat or print `.env.local`** or Railway variable values
- **SENDING_ENABLED stays false** until Ali says otherwise
- Drafts/CVs use only facts from the designed CV — never invent experience, numbers, dates or employment-type labels
- Batch Railway deploys/vars/cron config changes; ask before deleting services or data
- Commit after each completed step; **do NOT push** unless asked

## Data State (last known)
~7,500 jobs, 206 companies (118 active), ~664 `remote_eligible=yes`, ~322 pass pre-filter, ~74 Turkish-company jobs. Company matching scripts (`fix-company-names.ts`, `reclassify-backfill.ts`) have been written.

## Scripts
- `tsx --env-file=.env.local scripts/generate-cv-global.ts` — regenerate global ATS PDF, store in DB (unapproved)
- `tsx --env-file=.env.local scripts/fix-company-names.ts` — fix garbled company names + backfill company_id
- `tsx --env-file=.env.local scripts/reclassify-backfill.ts` — reclassify remote_eligible + full stats
- `tsx --env-file=.env.local scripts/turkish-stats.ts` — report Turkish-company jobs passing pre-filter
- `tsx --env-file=.env.local scripts/store-cv-tr.ts` — store TR CV in DB
- `tsx --env-file=.env.local scripts/seed-profile.ts` — seed profile from designed CV data
