-- ════════════════════════════════════════════════════════════════════════════
-- Quantum Care OS — database-level security
--   1. Request context helpers (app.user_id / app.role set per transaction)
--   2. Row-level security on every patient-linked and reward table (FORCE'd, so it
--      also applies to the table owner). The application role must NOT be a
--      superuser or have BYPASSRLS.
--   3. Append-only protection for the reward ledger, audit log and status histories
--   4. Required tasks can never be deleted
-- ════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION app_role() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('app.role', true), ''), 'anonymous')
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_is_privileged() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT app_role() IN ('system', 'super_admin')
$$;
--> statement-breakpoint
-- Team members led by the current user (team leaders).
CREATE OR REPLACE FUNCTION app_led_member_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE AS $$
  SELECT e.user_id FROM employees e JOIN teams t ON t.id = e.team_id WHERE t.leader_id = app_user_id()
$$;
--> statement-breakpoint

-- ── Patients: scope depends on role ─────────────────────────────────────────
ALTER TABLE patients ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE patients FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY patients_scope ON patients FOR ALL
USING (
  app_is_privileged()
  OR app_role() = 'operations'
  OR (app_role() = 'nutritionist' AND assigned_nutritionist_id = app_user_id())
  OR (app_role() = 'team_leader' AND (
        team_id IN (SELECT id FROM teams WHERE leader_id = app_user_id())
        OR assigned_nutritionist_id IN (SELECT app_led_member_ids())
        OR assigned_nutritionist_id = app_user_id()))
)
WITH CHECK (
  app_is_privileged()
  OR app_role() = 'operations'
  OR (app_role() = 'nutritionist' AND assigned_nutritionist_id = app_user_id())
  OR (app_role() = 'team_leader' AND (
        team_id IN (SELECT id FROM teams WHERE leader_id = app_user_id())
        OR assigned_nutritionist_id IN (SELECT app_led_member_ids())
        OR assigned_nutritionist_id = app_user_id()))
);
--> statement-breakpoint

-- ── Non-clinical patient-linked tables inherit patient visibility ───────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['memberships','patient_consents','patient_assignments','patient_journeys','journey_milestones','consultations']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON %I FOR ALL
      USING (app_is_privileged() OR EXISTS (SELECT 1 FROM patients p WHERE p.id = patient_id))
      WITH CHECK (app_is_privileged() OR EXISTS (SELECT 1 FROM patients p WHERE p.id = patient_id))$p$, t || '_scope', t);
  END LOOP;
END $$;
--> statement-breakpoint

-- ── Clinical tables: never visible to operations executives ─────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['patient_metrics','lifestyle_logs','patient_medications']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON %I FOR ALL
      USING (app_is_privileged() OR (app_role() IN ('nutritionist','team_leader') AND EXISTS (SELECT 1 FROM patients p WHERE p.id = patient_id)))
      WITH CHECK (app_is_privileged() OR (app_role() IN ('nutritionist','team_leader') AND EXISTS (SELECT 1 FROM patients p WHERE p.id = patient_id)))$p$, t || '_scope', t);
  END LOOP;
END $$;
--> statement-breakpoint

-- ── Documents: operations only see administrative documents ─────────────────
ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE documents FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY documents_scope ON documents FOR ALL
USING (
  app_is_privileged()
  OR (EXISTS (SELECT 1 FROM patients p WHERE p.id = patient_id)
      AND (app_role() <> 'operations' OR category IN ('consent_form','other') OR uploaded_by = app_user_id()))
)
WITH CHECK (
  app_is_privileged()
  OR (EXISTS (SELECT 1 FROM patients p WHERE p.id = patient_id)
      AND (app_role() <> 'operations' OR category IN ('consent_form','other')))
);
--> statement-breakpoint

-- ── Tasks: assignee, completer, or anyone who can see the patient ───────────
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tasks FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tasks_scope ON tasks FOR ALL
USING (
  app_is_privileged()
  OR assignee_id = app_user_id()
  OR completed_by = app_user_id()
  OR EXISTS (SELECT 1 FROM patients p WHERE p.id = patient_id)
)
WITH CHECK (
  app_is_privileged()
  OR EXISTS (SELECT 1 FROM patients p WHERE p.id = patient_id)
);
--> statement-breakpoint
ALTER TABLE task_activity_logs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE task_activity_logs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY task_logs_scope ON task_activity_logs FOR ALL
USING (app_is_privileged() OR EXISTS (SELECT 1 FROM tasks t WHERE t.id = task_id))
WITH CHECK (app_is_privileged() OR EXISTS (SELECT 1 FROM tasks t WHERE t.id = task_id));
--> statement-breakpoint

-- ── Follow-up records (clinical narrative) ──────────────────────────────────
ALTER TABLE follow_up_records ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE follow_up_records FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY follow_up_scope ON follow_up_records FOR ALL
USING (
  app_is_privileged()
  OR employee_id = app_user_id()
  OR (app_role() IN ('nutritionist','team_leader') AND EXISTS (SELECT 1 FROM patients p WHERE p.id = patient_id))
)
WITH CHECK (app_is_privileged() OR employee_id = app_user_id());
--> statement-breakpoint

-- ── Comments / internal notes ───────────────────────────────────────────────
ALTER TABLE comments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE comments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY comments_scope ON comments FOR ALL
USING (
  app_is_privileged()
  OR author_id = app_user_id()
  OR (patient_id IS NOT NULL AND EXISTS (SELECT 1 FROM patients p WHERE p.id = patient_id))
  OR (patient_id IS NULL AND app_role() <> 'anonymous')
)
WITH CHECK (app_is_privileged() OR author_id = app_user_id());
--> statement-breakpoint

-- ── Escalations ─────────────────────────────────────────────────────────────
ALTER TABLE escalations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE escalations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY escalations_read ON escalations FOR SELECT
USING (
  app_is_privileged()
  OR owner_id = app_user_id()
  OR created_by = app_user_id()
  OR (app_role() = 'team_leader' AND (patient_id IS NULL OR EXISTS (SELECT 1 FROM patients p WHERE p.id = patient_id)))
  OR (app_role() = 'nutritionist' AND patient_id IS NOT NULL AND EXISTS (SELECT 1 FROM patients p WHERE p.id = patient_id))
  OR (app_role() = 'operations' AND category = 'operational')
);
--> statement-breakpoint
CREATE POLICY escalations_write ON escalations FOR UPDATE
USING (app_is_privileged() OR owner_id = app_user_id())
WITH CHECK (app_is_privileged() OR owner_id = app_user_id());
--> statement-breakpoint
CREATE POLICY escalations_insert ON escalations FOR INSERT WITH CHECK (app_is_privileged());
--> statement-breakpoint

-- ── Notifications: own only; created by the system ──────────────────────────
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY notifications_read ON notifications FOR SELECT USING (app_role() = 'system' OR user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY notifications_update ON notifications FOR UPDATE USING (app_role() = 'system' OR user_id = app_user_id()) WITH CHECK (app_role() = 'system' OR user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY notifications_insert ON notifications FOR INSERT WITH CHECK (app_role() = 'system');
--> statement-breakpoint
CREATE POLICY notifications_delete ON notifications FOR DELETE USING (app_role() = 'system');
--> statement-breakpoint

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['reminders','notification_deliveries','webhook_events','duplicate_reviews']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON %I FOR ALL USING (app_is_privileged()) WITH CHECK (app_is_privileged())$p$, t || '_system', t);
  END LOOP;
END $$;
--> statement-breakpoint
-- Operations executives review duplicates.
CREATE POLICY duplicate_reviews_ops ON duplicate_reviews FOR ALL USING (app_role() = 'operations') WITH CHECK (app_role() = 'operations');
--> statement-breakpoint

-- ── Rewards: employees see their own; team leaders see their team ───────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['point_transactions','employee_wallets','redemption_requests']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON %I FOR SELECT USING (
        app_is_privileged() OR employee_id = app_user_id()
        OR (app_role() = 'team_leader' AND employee_id IN (SELECT app_led_member_ids())))$p$, t || '_read', t);
    EXECUTE format($p$CREATE POLICY %I ON %I FOR INSERT WITH CHECK (app_role() = 'system')$p$, t || '_insert', t);
    EXECUTE format($p$CREATE POLICY %I ON %I FOR UPDATE USING (app_role() = 'system') WITH CHECK (app_role() = 'system')$p$, t || '_update', t);
  END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE payout_records ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE payout_records FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY payouts_read ON payout_records FOR SELECT USING (
  app_is_privileged() OR EXISTS (SELECT 1 FROM redemption_requests r WHERE r.id = redemption_id)
);
--> statement-breakpoint
CREATE POLICY payouts_write ON payout_records FOR INSERT WITH CHECK (app_role() = 'system');
--> statement-breakpoint
CREATE POLICY payouts_update ON payout_records FOR UPDATE USING (app_role() = 'system') WITH CHECK (app_role() = 'system');
--> statement-breakpoint

-- ── Audit log: anyone authenticated can append; only founders/system can read ─
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY audit_insert ON audit_logs FOR INSERT WITH CHECK (app_role() <> 'anonymous');
--> statement-breakpoint
CREATE POLICY audit_read ON audit_logs FOR SELECT USING (app_is_privileged());
--> statement-breakpoint

-- ── Append-only enforcement ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION qc_forbid_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only: % is not permitted', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END $$;
--> statement-breakpoint
CREATE TRIGGER point_transactions_append_only BEFORE UPDATE OR DELETE ON point_transactions FOR EACH ROW EXECUTE FUNCTION qc_forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER point_transactions_no_truncate BEFORE TRUNCATE ON point_transactions FOR EACH STATEMENT EXECUTE FUNCTION qc_forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION qc_forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs FOR EACH STATEMENT EXECUTE FUNCTION qc_forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER redemption_history_append_only BEFORE UPDATE OR DELETE ON redemption_status_history FOR EACH ROW EXECUTE FUNCTION qc_forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER task_logs_append_only BEFORE UPDATE ON task_activity_logs FOR EACH ROW EXECUTE FUNCTION qc_forbid_mutation();
--> statement-breakpoint

-- Tasks are never deleted by users (cancellation requires an audited status change).
CREATE OR REPLACE FUNCTION qc_forbid_task_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF app_role() <> 'system' THEN
    RAISE EXCEPTION 'Tasks cannot be deleted; cancel them with a documented reason instead'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END $$;
--> statement-breakpoint
CREATE TRIGGER tasks_no_delete BEFORE DELETE ON tasks FOR EACH ROW EXECUTE FUNCTION qc_forbid_task_delete();
--> statement-breakpoint

-- Redemption state machine guard (defence in depth; the service layer validates first).
CREATE OR REPLACE FUNCTION qc_redemption_transition_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.points <> OLD.points OR NEW.amount_paise <> OLD.amount_paise OR NEW.employee_id <> OLD.employee_id THEN
    RAISE EXCEPTION 'Redemption amount and owner are immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  IF NOT (
       (OLD.status = 'requested'    AND NEW.status IN ('under_review','approved','rejected'))
    OR (OLD.status = 'under_review' AND NEW.status IN ('approved','rejected'))
    OR (OLD.status = 'approved'     AND NEW.status IN ('processing','paid','rejected'))
    OR (OLD.status = 'processing'   AND NEW.status IN ('paid','failed'))
    OR (OLD.status = 'failed'       AND NEW.status IN ('processing','rejected'))
  ) THEN
    RAISE EXCEPTION 'Invalid redemption transition % -> %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER redemption_transition_guard BEFORE UPDATE ON redemption_requests FOR EACH ROW EXECUTE FUNCTION qc_redemption_transition_guard();
