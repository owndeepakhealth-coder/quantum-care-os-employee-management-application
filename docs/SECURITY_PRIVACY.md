# Security & privacy

> Security features support — but do not by themselves establish — compliance with India's **Digital Personal Data Protection Act, 2023 (DPDP Act)** and its rules, or with healthcare-specific obligations (e.g. clinical-record retention, telemedicine practice guidelines, professional confidentiality). Have the deployment, consent wording, retention schedule and reward programme reviewed by qualified legal and compliance advisers before processing real patient data.

## Access control (two independent layers)

**1. Action permissions (service layer).** Every server action and API route authenticates the session and checks a named permission (`patients.create`, `tasks.verify`, `rewards.approve_redemptions`, …). Defaults per role are in `src/server/auth/permissions.ts`; the Super Admin can adjust them in *Settings → Roles & permissions* (four Super Admin permissions are locked to prevent lock-out). Ownership rules are also enforced in code — e.g. only the assignee (or their team leader) can complete a task, nobody can verify their own work, approve their own redemption or adjust their own wallet.

**2. PostgreSQL row-level security (database layer).** Each request runs in a transaction tagged with `app.user_id` / `app.role`. Policies (in `drizzle/0001_security.sql`, `FORCE`d so they also bind the table owner):

| Data | Super Admin / system | Team Leader | Nutritionist | Operations |
|---|---|---|---|---|
| Patients & patient-linked admin data | all | own team's patients | assigned patients only | all (administrative) |
| Metrics, lifestyle logs, medications | all | team | assigned | **none** |
| Documents | all | team | assigned | consent & admin documents only |
| Follow-up narratives | all | team | assigned (+ own records) | own records only |
| Notifications | — | own | own | own |
| Wallets, ledger, redemptions | all | own + team members | own | own |
| Audit log | read | insert only | insert only | insert only |

A session without identity sees nothing. Cross-user writes (notifications, escalations, ledger postings) are only possible inside an explicit, narrowly scoped `asSystem()` call after authorisation. The test suite verifies isolation with raw SQL, not just through the UI.

> The app must connect with a role that is **not** a superuser and has **NOBYPASSRLS** — superusers silently bypass RLS. `npm run db:migrate` prints a warning if this is misconfigured; the test suite refuses to run.

## Authentication & sessions

- Passwords: scrypt (N = 2¹⁵, r = 8, p = 1, 16-byte salt); minimum 10 characters with letters and digits; temporary passwords must be changed at first sign-in.
- Lockout: 5 failed attempts → 15-minute lock; failed sign-ins audited (email masked); constant-time comparison with a dummy hash for unknown users.
- Sessions: 256-bit random token in an `HttpOnly`, `SameSite=Lax`, `Secure` (`__Host-` prefixed in production) cookie; only its SHA-256 is stored; 12-hour idle expiry, 7-day absolute limit; deactivation and password reset revoke all sessions.
- CSRF: Next.js Server Actions verify `Origin`; mutating API routes check `Origin` against the host.
- Headers: CSP (no third-party origins), `X-Frame-Options: DENY`, `nosniff`, strict referrer policy, permissions policy, HSTS in production.
- Recommended next step: multi-factor authentication for Super Admin and team leader accounts (or SSO).

## Encryption

- **In transit:** serve only over HTTPS; use `sslmode=require` for database connections.
- **At rest (application layer):** phone, email, emergency contact, health conditions, clinician notes, duplicate-review candidates and webhook payloads are AES-256-GCM encrypted; phone/email have HMAC blind indexes for duplicate detection. Uploaded documents are AES-256-GCM encrypted on disk and served only through an authorised, audited download route (content-type sniffed on upload; PDF/JPG/PNG/WEBP only; 10 MB limit).
- **At rest (infrastructure):** enable disk/volume encryption and encrypted backups on the database host or managed service.
- Keys live in environment variables/secret manager — never in the repository. Back them up separately.

## Audit trail

`audit_logs` is append-only (database trigger + RLS) and records sign-ins and failures, patient record views, every create/update, assignments and reassignments, consent changes, task outcomes, verifications, escalation actions, reward rule/template/setting changes (with before/after), ledger adjustments, redemption transitions, exports and downloads — with actor, role, IP and user agent. The points ledger is additionally hash-chained per employee and verifiable on demand.

## Data minimisation in outbound channels

- Push and email notifications contain only generic text plus a patient **ID** (e.g. "A weekly review for QC-2611-0003 is due in 1 hour") — never names or clinical details. Email bodies tell staff to sign in for details.
- Leaderboards and performance views contain aggregates only.
- The ICS calendar feed contains task type + patient ID only, behind an unguessable, rotatable token.
- Nothing is sent to GoHighLevel; inbound payloads are encrypted at rest.

## DPDP-oriented features

| Need | Feature |
|---|---|
| Notice & consent | Per-purpose, append-only consent records (care data processing, WhatsApp, email, research) with capture method; missing consent shown as a pending item |
| Purpose limitation & least privilege | Role-scoped RLS; operations cannot see clinical data |
| Right to access | *Patient → Data protection → Export data (JSON)* (audited) |
| Right to erasure / correction | *Anonymise* removes personal and clinical data while keeping de-identified operational and reward history; admin details editable with audit |
| Accountability | Immutable audit log, documented configuration history |
| Breach readiness | Audit trail of access & exports; keep an incident-response procedure and notification process outside the app |

Retention: define how long records are kept after membership ends (consider medical-record retention expectations) and apply erasure accordingly — automated retention jobs are a recommended follow-up once the schedule is agreed.

## Clinical safety boundaries

- No automated diagnosis, medication change suggestions or outcome promises anywhere in the system; medications are record-only ("as reported / prescribed"), and stops are recorded only as physician-directed.
- Alerts use **clinician-approved** thresholds only (draft thresholds never fire). Seeded demo thresholds are labelled as not clinically approved and trigger a warning banner.
- Patient-reported concerns route to a designated clinician with the configurable, approved escalation protocol displayed on the escalation.
- Rewards never depend on glucose/HbA1c values or medication reduction, and documented non-response or escalation is never penalised.

## Reporting a vulnerability

Contact the system owner privately; do not file public issues containing patient or security details.
