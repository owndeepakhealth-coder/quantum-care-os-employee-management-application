ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "review_call_every_days" integer;--> statement-breakpoint
ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "review_call_start_date" date;--> statement-breakpoint
-- New task type used for recurring review calls.
INSERT INTO "task_types" ("code", "name", "description", "category", "default_role", "default_duration_minutes", "difficulty_weight", "min_summary_chars", "requires_contact")
VALUES ('review_call', 'Review call', 'Regular progress review call with the patient on a fixed cycle (for example every 15 days).', 'review', 'nutritionist', 20, 1.5, 40, true)
ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
-- The data changes below run as the system role (row-level security is forced on these tables).
SELECT set_config('app.role', 'system', true);--> statement-breakpoint
-- Clinic request (December 2026): patients who joined in October 2026 get a review call
-- every 15 days, counted from their joining (enrolment) date. The scheduler creates the
-- tasks; staff can change or stop the cadence on each patient's page.
WITH joined AS (
  SELECT DISTINCT ON (patient_id) patient_id, enrollment_date
  FROM memberships
  ORDER BY patient_id, enrollment_date ASC
), updated AS (
  UPDATE patients p
  SET review_call_every_days = 15, review_call_start_date = j.enrollment_date, updated_at = now()
  FROM joined j
  WHERE j.patient_id = p.id
    AND j.enrollment_date BETWEEN DATE '2026-10-01' AND DATE '2026-10-31'
    AND p.status = 'active'
    AND p.review_call_every_days IS NULL
  RETURNING p.id
)
INSERT INTO audit_logs (actor_role, action, entity_type, summary, after)
SELECT 'system', 'patient.review_calls_bulk', 'patient',
  'Review call every 15 days set for ' || count(*) || ' active patient(s) who joined in October 2026',
  jsonb_build_object('everyDays', 15, 'joinedFrom', '2026-10-01', 'joinedTo', '2026-10-31', 'patients', count(*))
FROM updated HAVING count(*) > 0;--> statement-breakpoint
-- No tasks on Sundays: take Sunday out of the stored working days (if an admin had added it).
UPDATE app_settings
SET value = jsonb_set(value, '{workingHours,days}', coalesce((SELECT jsonb_agg(d) FROM jsonb_array_elements(value->'workingHours'->'days') d WHERE d::text <> '0'), '[1,2,3,4,5,6]'::jsonb))
WHERE key = 'org' AND value->'workingHours'->'days' @> '0'::jsonb;--> statement-breakpoint
SELECT set_config('app.role', '', true);
