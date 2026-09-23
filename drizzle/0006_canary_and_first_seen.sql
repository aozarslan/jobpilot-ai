-- Add AI-canary detection columns and first_seen_at fallback date to jobs table
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "first_seen_at" timestamp DEFAULT now();
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "ai_canary" boolean DEFAULT false;
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "canary_snippet" text;

-- Backfill first_seen_at from ingested_at for existing rows
UPDATE "jobs" SET "first_seen_at" = "ingested_at" WHERE "first_seen_at" IS NULL;
