-- Add answer_bank JSON column to profile for reusable application answers
ALTER TABLE "profile" ADD COLUMN IF NOT EXISTS "answer_bank" jsonb;
