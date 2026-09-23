CREATE TABLE "applications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid,
	"cover_letter" text,
	"email_body" text,
	"cv_highlights" jsonb,
	"apply_email" text,
	"apply_email_source" text,
	"status" text DEFAULT 'draft',
	"gmail_thread_id" text,
	"gmail_message_id" text,
	"sent_at" timestamp,
	"last_reply_at" timestamp,
	"follow_up_drafted" boolean DEFAULT false,
	"follow_up_sent" boolean DEFAULT false,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "companies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"domain" text,
	"careers_url" text,
	"ats_type" text NOT NULL,
	"ats_board_token" text,
	"is_turkish" boolean DEFAULT false,
	"country" text DEFAULT 'US',
	"notes" text,
	"is_active" boolean DEFAULT true,
	"last_checked_at" timestamp,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "cv_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"variant" text NOT NULL,
	"version" integer NOT NULL,
	"pdf_data" "bytea" NOT NULL,
	"filename" text NOT NULL,
	"approved" boolean DEFAULT false,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "job_scores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid,
	"fit_score" integer,
	"eligible_from_turkey" text,
	"seniority_match" text,
	"matching_skills" jsonb,
	"missing_skills" jsonb,
	"red_flags" jsonb,
	"reason" text,
	"tokens_used" integer DEFAULT 0,
	"scored_at" timestamp DEFAULT now(),
	CONSTRAINT "job_scores_job_id_unique" UNIQUE("job_id")
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid,
	"company_name" text NOT NULL,
	"title" text NOT NULL,
	"location" text,
	"remote_eligible" boolean,
	"employment_type" text DEFAULT 'full-time',
	"salary_min" integer,
	"salary_max" integer,
	"salary_currency" text DEFAULT 'USD',
	"description" text,
	"apply_url" text,
	"external_id" text,
	"source" text NOT NULL,
	"posted_at" timestamp,
	"ingested_at" timestamp DEFAULT now(),
	"status" text DEFAULT 'new'
);
--> statement-breakpoint
CREATE TABLE "logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_type" text NOT NULL,
	"source" text,
	"status" text,
	"message" text,
	"metadata" jsonb,
	"tokens_used" integer DEFAULT 0,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "preferences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"target_roles" jsonb,
	"min_salary_usd" integer DEFAULT 0,
	"min_salary_try" integer DEFAULT 0,
	"work_types" jsonb,
	"preferred_countries" jsonb,
	"preferred_timezones" jsonb,
	"blacklisted_companies" jsonb,
	"max_emails_per_day" integer DEFAULT 20,
	"gmail_access_token" text,
	"gmail_refresh_token" text,
	"gmail_token_expiry" timestamp,
	"gmail_email" text,
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "profile" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"full_name" text,
	"title" text,
	"email" text,
	"phone" text,
	"location" text,
	"linkedin_url" text,
	"github_url" text,
	"summary" text,
	"skills" jsonb,
	"experience" jsonb,
	"projects" jsonb,
	"education" jsonb,
	"languages" jsonb,
	"certifications" jsonb,
	"raw_cv_text" text,
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "send_queue" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid,
	"scheduled_at" timestamp NOT NULL,
	"sent_at" timestamp,
	"status" text DEFAULT 'pending',
	"error" text,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_scores" ADD CONSTRAINT "job_scores_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "send_queue" ADD CONSTRAINT "send_queue_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE no action ON UPDATE no action;