-- KVKK/privacy-page flag for speculative recruiting emails
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "speculative_email_kvkk" boolean DEFAULT false;
