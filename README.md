# JobPilot

A **human-in-the-loop job-search assistant**: it finds roles, scores them against a profile with Claude, drafts
tailored application emails and sends them through Gmail — **only after the owner reviews and approves each one** —
then tracks replies.

> 🇹🇷 Kısaca: iş ilanlarını toplayan, Claude ile profile göre puanlayan, başvuru e-postalarını taslaklayan ve
> **onayından sonra** Gmail ile gönderip cevapları takip eden kişisel iş arama asistanı.

## How it works

1. **Ingest** — pulls listings from ATS and job-board APIs: Ashby, Greenhouse, Lever, Recruitee, SmartRecruiters,
   Teamtailor, Workable, Himalayas, RemoteOK, Remotive and We Work Remotely (`lib/ats/*`).
2. **Classify & score** — rule-based classification plus Claude scoring against the stored profile (`lib/jobs`, `lib/claude/score.ts`).
3. **Canary check** — listings that contain embedded instructions aimed at AI agents are flagged for manual review
   instead of being processed automatically (`lib/jobs/canary.ts`).
4. **Draft** — tailored emails and CV variants (PDF via `pdfkit`) generated with Claude (`lib/claude/draft.ts`).
5. **Approve & send** — nothing leaves without explicit approval; sending goes through the Gmail API with a send queue (`lib/gmail`).
6. **Track** — reply polling updates each application's status (`lib/gmail/poll.ts`).
7. **Apply assist** — answer bank, form-filling helpers and an apply policy for ATS forms (`lib/apply`).

Scheduled jobs (see `vercel.json`): ingest daily, send queue every 5 minutes, reply polling every 4 hours.

## Security design

- Default-deny `middleware.ts`: everything requires a session except an explicit public allow-list.
- Machine endpoints (`/api/cron/*`, `/api/apply/*`, …) require an `x-cron-secret` header; `/api/internal/*` requires both
  the secret **and** a session.
- Admin login with bcrypt-hashed password and `iron-session` encrypted cookies.
- Secrets only via environment variables — see `.env.example`. The seed data in this repository uses placeholder contact details.

## Stack

Next.js 16 (App Router) · TypeScript · Drizzle ORM + PostgreSQL · Anthropic SDK · Gmail API (`googleapis`) ·
`pdfkit` · Tailwind + Radix UI · Vitest.

## Getting started

```bash
npm install
cp .env.example .env.local      # fill in DATABASE_URL, SESSION_SECRET, ANTHROPIC_API_KEY, Google OAuth, ...
npm run hash-password           # create ADMIN_PASSWORD_HASH
npm run db:migrate && npm run db:seed
npm run dev
```

## Status

Maintenance mode — feature complete; only bug fixes.
