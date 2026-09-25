ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "hires_emea" boolean DEFAULT false NOT NULL;
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "hires_emea_evidence" text;
ALTER TABLE "job_scores" ADD COLUMN IF NOT EXISTS "scored_by" text DEFAULT 'haiku';
