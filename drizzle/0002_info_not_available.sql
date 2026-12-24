ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "info_not_available" text[] DEFAULT '{}'::text[] NOT NULL;
