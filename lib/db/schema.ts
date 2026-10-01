import {
  pgTable, uuid, text, integer, boolean, timestamp, jsonb, uniqueIndex
} from 'drizzle-orm/pg-core'
import { customType } from 'drizzle-orm/pg-core'

const bytea = customType<{ data: Buffer }>({
  dataType() { return 'bytea' },
})

export const profile = pgTable('profile', {
  id:               uuid('id').defaultRandom().primaryKey(),
  full_name:        text('full_name'),
  title:            text('title'),
  email:            text('email'),
  phone:            text('phone'),
  location:         text('location'),
  linkedin_url:     text('linkedin_url'),
  github_url:       text('github_url'),
  summary:          text('summary'),
  skills:           jsonb('skills').$type<Record<string, string[]>>(),
  experience:       jsonb('experience').$type<Record<string, unknown>[]>(),
  projects:         jsonb('projects').$type<Record<string, unknown>[]>(),
  education:        jsonb('education').$type<Record<string, unknown>[]>(),
  languages:        jsonb('languages').$type<Record<string, unknown>[]>(),
  certifications:   jsonb('certifications').$type<Record<string, unknown>[]>(),
  raw_cv_text:      text('raw_cv_text'),
  answer_bank:      jsonb('answer_bank').$type<Record<string, string>>(),
  updated_at:       timestamp('updated_at').defaultNow(),
})

export const preferences = pgTable('preferences', {
  id:                     uuid('id').defaultRandom().primaryKey(),
  target_roles:           jsonb('target_roles').$type<string[]>(),
  min_salary_usd:         integer('min_salary_usd').default(0),
  min_salary_try:         integer('min_salary_try').default(0),
  work_types:             jsonb('work_types').$type<string[]>(),
  preferred_countries:    jsonb('preferred_countries').$type<string[]>(),
  preferred_timezones:    jsonb('preferred_timezones').$type<string[]>(),
  blacklisted_companies:  jsonb('blacklisted_companies').$type<string[]>(),
  max_emails_per_day:     integer('max_emails_per_day').default(20),
  gmail_access_token:     text('gmail_access_token'),
  gmail_refresh_token:    text('gmail_refresh_token'),
  gmail_token_expiry:     timestamp('gmail_token_expiry'),
  gmail_email:            text('gmail_email'),
  updated_at:             timestamp('updated_at').defaultNow(),
})

export const companies = pgTable('companies', {
  id:             uuid('id').defaultRandom().primaryKey(),
  name:           text('name').notNull().unique(),
  domain:         text('domain'),
  careers_url:    text('careers_url'),
  ats_type:       text('ats_type').notNull(),
  ats_board_token:text('ats_board_token'),
  is_turkish:     boolean('is_turkish').default(false),
  country:        text('country').default('US'),
  notes:                    text('notes'),
  is_active:                boolean('is_active').default(true),
  last_checked_at:          timestamp('last_checked_at'),
  speculative_email:        text('speculative_email'),
  speculative_email_source: text('speculative_email_source'),
  speculative_email_kvkk:   boolean('speculative_email_kvkk').default(false),
  speculative_last_sent_at: timestamp('speculative_last_sent_at'),
  created_at:               timestamp('created_at').defaultNow(),
  hires_emea:               boolean('hires_emea').default(false).notNull(),
  hires_emea_evidence:      text('hires_emea_evidence'),
})

export const jobs = pgTable('jobs', {
  id:               uuid('id').defaultRandom().primaryKey(),
  company_id:       uuid('company_id').references(() => companies.id),
  company_name:     text('company_name').notNull(),
  title:            text('title').notNull(),
  location:         text('location'),
  remote_eligible:  boolean('remote_eligible'),
  employment_type:  text('employment_type').default('full-time'),
  salary_min:       integer('salary_min'),
  salary_max:       integer('salary_max'),
  salary_currency:  text('salary_currency').default('USD'),
  description:      text('description'),
  apply_url:        text('apply_url'),
  external_id:      text('external_id'),
  source:           text('source').notNull(),
  posted_at:        timestamp('posted_at'),
  first_seen_at:    timestamp('first_seen_at').defaultNow(),  // reliable fallback when posted_at is stale
  ingested_at:      timestamp('ingested_at').defaultNow(),
  status:           text('status').default('new'),
  ai_canary:        boolean('ai_canary'),                     // null=unscanned, false=clean, true=has canary trap
  canary_snippet:   text('canary_snippet'),                   // matched phrase that triggered the flag
  direct_apply_url: text('direct_apply_url'),                 // resolved direct ATS/company URL (aggregator jobs only)
  direct_apply_source: text('direct_apply_source'),           // 'greenhouse' | 'lever' | 'ashby' | 'careers_page' | 'email' | …
}, (table) => ({
  dedup_idx: uniqueIndex('jobs_dedup_idx').on(table.company_name, table.title, table.external_id),
}))

export const job_scores = pgTable('job_scores', {
  id:                     uuid('id').defaultRandom().primaryKey(),
  job_id:                 uuid('job_id').unique().references(() => jobs.id),
  fit_score:              integer('fit_score'),
  eligible_from_turkey:   text('eligible_from_turkey'),
  seniority_match:        text('seniority_match'),
  matching_skills:        jsonb('matching_skills').$type<string[]>(),
  missing_skills:         jsonb('missing_skills').$type<string[]>(),
  red_flags:              jsonb('red_flags').$type<string[]>(),
  reason:                 text('reason'),
  tokens_used:            integer('tokens_used').default(0),
  scored_at:              timestamp('scored_at').defaultNow(),
  scored_by:              text('scored_by').default('haiku'),
})

export const applications = pgTable('applications', {
  id:                 uuid('id').defaultRandom().primaryKey(),
  job_id:             uuid('job_id').references(() => jobs.id),
  cover_letter:       text('cover_letter'),
  email_body:         text('email_body'),
  cv_highlights:      jsonb('cv_highlights').$type<string[]>(),
  cv_variant:         text('cv_variant').default('global'),  // 'tr' | 'global'
  apply_email:        text('apply_email'),
  apply_email_source: text('apply_email_source'),
  status:             text('status').default('draft'),
  gmail_thread_id:    text('gmail_thread_id'),
  gmail_message_id:   text('gmail_message_id'),
  sent_at:            timestamp('sent_at'),
  last_reply_at:      timestamp('last_reply_at'),
  follow_up_drafted:  boolean('follow_up_drafted').default(false),
  follow_up_sent:     boolean('follow_up_sent').default(false),
  source:             text('source').default('job'),   // 'job' | 'speculative'
  company_id:         uuid('company_id').references(() => companies.id),
  ats_form_data:      jsonb('ats_form_data').$type<Record<string, string>>(),
  created_at:         timestamp('created_at').defaultNow(),
  updated_at:         timestamp('updated_at').defaultNow(),
})

export const send_queue = pgTable('send_queue', {
  id:             uuid('id').defaultRandom().primaryKey(),
  application_id: uuid('application_id').references(() => applications.id),
  scheduled_at:   timestamp('scheduled_at').notNull(),
  sent_at:        timestamp('sent_at'),
  status:         text('status').default('pending'),
  error:          text('error'),
  created_at:     timestamp('created_at').defaultNow(),
})

export const logs = pgTable('logs', {
  id:           uuid('id').defaultRandom().primaryKey(),
  event_type:   text('event_type').notNull(),
  source:       text('source'),
  status:       text('status'),
  message:      text('message'),
  metadata:     jsonb('metadata').$type<Record<string, unknown>>(),
  tokens_used:  integer('tokens_used').default(0),
  created_at:   timestamp('created_at').defaultNow(),
})

export const cv_versions = pgTable('cv_versions', {
  id:         uuid('id').defaultRandom().primaryKey(),
  variant:    text('variant').notNull(),
  version:    integer('version').notNull(),
  pdf_data:   bytea('pdf_data').notNull(),
  filename:   text('filename').notNull(),
  approved:   boolean('approved').default(false),
  created_at: timestamp('created_at').defaultNow(),
})
