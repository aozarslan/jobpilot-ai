UPDATE jobs SET company_id = null WHERE company_id IS NOT NULL;
--> statement-breakpoint
DELETE FROM companies;
--> statement-breakpoint
ALTER TABLE "companies" DROP CONSTRAINT IF EXISTS "companies_name_unique";
--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_name_unique" UNIQUE("name");
