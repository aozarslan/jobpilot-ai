-- JobPilot DB Schema
-- Run in order: 001 → 002 → 003

-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ─────────────────────────────────────────────
-- 1. profile (single row per user)
-- ─────────────────────────────────────────────
CREATE TABLE profile (
  id             uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name      text NOT NULL DEFAULT '',
  title          text DEFAULT '',
  email          text DEFAULT '',
  phone          text DEFAULT '',
  location       text DEFAULT '',
  linkedin_url   text DEFAULT '',
  github_url     text DEFAULT '',
  summary        text DEFAULT '',
  skills         jsonb DEFAULT '{"languages":[],"backend":[],"frontend":[],"ai_ml":[],"databases":[],"devops":[]}',
  experience     jsonb DEFAULT '[]',
  projects       jsonb DEFAULT '[]',
  education      jsonb DEFAULT '[]',
  languages      jsonb DEFAULT '[]',
  certifications jsonb DEFAULT '[]',
  raw_cv_text    text DEFAULT '',
  cv_pdf_url     text DEFAULT '',
  updated_at     timestamptz DEFAULT now()
);

-- ─────────────────────────────────────────────
-- 2. preferences (single row per user)
-- ─────────────────────────────────────────────
CREATE TABLE preferences (
  id                    uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  target_roles          text[] DEFAULT ARRAY['Backend Engineer','Full-Stack Engineer','ML Engineer','Data Engineer'],
  min_salary_usd        integer DEFAULT 0,
  min_salary_try        integer DEFAULT 0,
  work_types            text[] DEFAULT ARRAY['remote'],
  preferred_countries   text[] DEFAULT ARRAY['worldwide','EMEA','Europe','Turkey'],
  preferred_timezones   text[] DEFAULT ARRAY['UTC','UTC+1','UTC+2','UTC+3'],
  blacklisted_companies text[] DEFAULT ARRAY[]::text[],
  max_emails_per_day    integer DEFAULT 20,
  -- Gmail OAuth tokens (stored encrypted at app level, but kept here for simplicity)
  gmail_access_token    text,
  gmail_refresh_token   text,
  gmail_token_expiry    timestamptz,
  gmail_email           text,
  updated_at            timestamptz DEFAULT now()
);

-- ─────────────────────────────────────────────
-- 3. companies (ATS seed list)
-- ─────────────────────────────────────────────
CREATE TABLE companies (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  domain          text,
  careers_url     text,
  ats_type        text NOT NULL CHECK (ats_type IN ('greenhouse','lever','ashby','remotive','remoteok','himalayas','wwr','manual')),
  ats_board_token text,          -- slug used in ATS API calls
  is_turkish      boolean DEFAULT false,
  country         text DEFAULT 'US',
  notes           text,
  is_active       boolean DEFAULT true,
  last_checked_at timestamptz,
  created_at      timestamptz DEFAULT now()
);

-- ─────────────────────────────────────────────
-- 4. jobs (normalized postings)
-- ─────────────────────────────────────────────
CREATE TABLE jobs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid REFERENCES companies(id) ON DELETE SET NULL,
  company_name     text NOT NULL,
  title            text NOT NULL,
  location         text DEFAULT '',
  remote_eligible  boolean,      -- inferred from location/description
  employment_type  text DEFAULT 'full-time',
  salary_min       integer,
  salary_max       integer,
  salary_currency  text DEFAULT 'USD',
  description      text DEFAULT '',
  apply_url        text,
  external_id      text,         -- ATS-native job ID for dedup
  source           text NOT NULL, -- 'greenhouse','lever',etc.
  posted_at        timestamptz,
  ingested_at      timestamptz DEFAULT now(),
  status           text DEFAULT 'new' CHECK (status IN ('new','scoring','queued','skipped','applied','closed')),
  UNIQUE NULLS NOT DISTINCT (company_name, title, location)
);

-- ─────────────────────────────────────────────
-- 5. job_scores
-- ─────────────────────────────────────────────
CREATE TABLE job_scores (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id                uuid REFERENCES jobs(id) ON DELETE CASCADE UNIQUE,
  fit_score             integer CHECK (fit_score BETWEEN 0 AND 100),
  eligible_from_turkey  text CHECK (eligible_from_turkey IN ('yes','no','unclear')),
  seniority_match       text CHECK (seniority_match IN ('junior','mid','senior','mismatch','unclear')),
  matching_skills       text[] DEFAULT ARRAY[]::text[],
  missing_skills        text[] DEFAULT ARRAY[]::text[],
  red_flags             text[] DEFAULT ARRAY[]::text[],
  reason                text,
  tokens_used           integer DEFAULT 0,
  scored_at             timestamptz DEFAULT now()
);

-- ─────────────────────────────────────────────
-- 6. applications
-- ─────────────────────────────────────────────
CREATE TABLE applications (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id              uuid REFERENCES jobs(id) ON DELETE CASCADE,
  cover_letter        text DEFAULT '',
  email_body          text DEFAULT '',
  cv_highlights       text[] DEFAULT ARRAY[]::text[],
  apply_email         text,
  apply_email_source  text CHECK (apply_email_source IN ('ats','careers_page','hunter','manual')),
  status              text DEFAULT 'draft' CHECK (status IN (
    'draft','approved','sent','applied_via_ats','replied','interview','offer','rejected','ghosted'
  )),
  gmail_thread_id     text,
  gmail_message_id    text,
  sent_at             timestamptz,
  last_reply_at       timestamptz,
  follow_up_drafted   boolean DEFAULT false,
  follow_up_sent      boolean DEFAULT false,
  created_at          timestamptz DEFAULT now(),
  updated_at          timestamptz DEFAULT now()
);

-- ─────────────────────────────────────────────
-- 7. send_queue (rate-limited email schedule)
-- ─────────────────────────────────────────────
CREATE TABLE send_queue (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id    uuid REFERENCES applications(id) ON DELETE CASCADE,
  scheduled_at      timestamptz NOT NULL,
  sent_at           timestamptz,
  status            text DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  error             text,
  created_at        timestamptz DEFAULT now()
);

-- ─────────────────────────────────────────────
-- 8. logs (cron & system events)
-- ─────────────────────────────────────────────
CREATE TABLE logs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type  text NOT NULL,
  source      text,
  status      text CHECK (status IN ('success','error','warning','info')),
  message     text,
  metadata    jsonb DEFAULT '{}',
  tokens_used integer DEFAULT 0,
  created_at  timestamptz DEFAULT now()
);

-- ─────────────────────────────────────────────
-- Indexes
-- ─────────────────────────────────────────────
CREATE INDEX idx_jobs_status ON jobs(status);
CREATE INDEX idx_jobs_ingested ON jobs(ingested_at DESC);
CREATE INDEX idx_jobs_company ON jobs(company_id);
CREATE INDEX idx_job_scores_score ON job_scores(fit_score DESC);
CREATE INDEX idx_applications_status ON applications(status);
CREATE INDEX idx_applications_sent_at ON applications(sent_at);
CREATE INDEX idx_logs_created ON logs(created_at DESC);
CREATE INDEX idx_logs_event_type ON logs(event_type);

-- ─────────────────────────────────────────────
-- Auto-update updated_at
-- ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_applications_updated_at
  BEFORE UPDATE ON applications
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

CREATE TRIGGER trg_profile_updated_at
  BEFORE UPDATE ON profile
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

CREATE TRIGGER trg_preferences_updated_at
  BEFORE UPDATE ON preferences
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();
