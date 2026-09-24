-- Direct apply URL resolution for aggregator-sourced jobs.
-- Aggregator apply URLs (WWR, RemoteOK, Remotive, Himalayas) point to the aggregator,
-- not the employer. We resolve a direct ATS or company URL and store it here.
-- Jobs that cannot be resolved are set to status='no_direct_apply' (not scored/drafted).
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "direct_apply_url" text;
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "direct_apply_source" text;
