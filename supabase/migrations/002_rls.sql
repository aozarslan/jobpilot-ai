-- Row Level Security policies
-- Single-user app: all rows belong to the authenticated user.

ALTER TABLE profile ENABLE ROW LEVEL SECURITY;
ALTER TABLE preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE job_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE send_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE logs ENABLE ROW LEVEL SECURITY;

-- profile: user can only see/edit their own row
CREATE POLICY "profile_owner" ON profile
  USING (id = auth.uid()) WITH CHECK (id = auth.uid());

-- preferences: user can only see/edit their own row
CREATE POLICY "preferences_owner" ON preferences
  USING (id = auth.uid()) WITH CHECK (id = auth.uid());

-- companies, jobs, scores, applications, queue, logs: any authenticated user
-- (single-user app — just block unauthenticated access)
CREATE POLICY "authenticated_read_companies" ON companies
  FOR ALL USING (auth.role() = 'authenticated');

CREATE POLICY "authenticated_read_jobs" ON jobs
  FOR ALL USING (auth.role() = 'authenticated');

CREATE POLICY "authenticated_read_scores" ON job_scores
  FOR ALL USING (auth.role() = 'authenticated');

CREATE POLICY "authenticated_read_applications" ON applications
  FOR ALL USING (auth.role() = 'authenticated');

CREATE POLICY "authenticated_read_queue" ON send_queue
  FOR ALL USING (auth.role() = 'authenticated');

CREATE POLICY "authenticated_read_logs" ON logs
  FOR ALL USING (auth.role() = 'authenticated');

-- Service role bypass (used by cron/API routes with service key)
-- Supabase service_role always bypasses RLS automatically.
