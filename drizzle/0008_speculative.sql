-- Speculative applications: recruiting email on companies, source+company_id on applications
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "speculative_email" text;
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "speculative_email_source" text;
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "speculative_last_sent_at" timestamp;

ALTER TABLE "applications" ADD COLUMN IF NOT EXISTS "source" text DEFAULT 'job';
ALTER TABLE "applications" ADD COLUMN IF NOT EXISTS "company_id" uuid REFERENCES "companies"("id");
