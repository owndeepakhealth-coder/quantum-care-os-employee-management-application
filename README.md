# Quantum Care OS

Internal patient-success management system for **Dr Deepak's Holistic Diabetes Care & Research Centre** — built for the nutritionists, patient success managers, team leaders, operations executives and the founder who deliver the **L2 Quantum Membership** programme.

> The goal: no Quantum Membership patient gets forgotten, no important follow-up is missed without visibility, and every employee is fairly recognised for consistent, high-quality patient care.

This is a working application, not a prototype: every button is wired to a validated, permission-checked server action backed by PostgreSQL, a background scheduler sends reminders and escalations even when nobody is signed in, and an automated test suite exercises the full onboarding → follow-up → points → payout → reporting workflow.

---

## What it does

| Area | Highlights |
|---|---|
| **Roles & access** | Super Admin (Founder), Team Leader, Nutritionist / PSM, Operations Executive. Permissions enforced in the service layer **and** by PostgreSQL row-level security (nutritionists see only assigned patients, team leaders their team, operations never see clinical data). Configurable permission matrix. |
| **Automatic onboarding** | Patient ID generation, duplicate detection (phone / email / name + age, configurable), workload-based or manual assignment, journey generation, nutritionist notification, onboarding & assignment SLA tracking, missing information surfaced as pending tasks. Manual entry, CSV import and an authenticated GoHighLevel webhook. |
| **90-day journey** | Editable, **versioned** 4-phase roadmap (28 scheduled activities) plus a continuation template for 6/12-month plans. Repeat, transition or close cycles deliberately — the relationship never ends automatically at day 90. The onboarding call always comes first (also for late registrations), and nothing is ever scheduled on a non-working day (Sunday by default). Optional **review calls** on a fixed cycle (e.g. every 15 days) per patient or in bulk by joining date. |
| **Daily task dashboard** | Personal dashboard with all 12 requested counters, *Today's priorities* sorted by urgency, My patients, upcoming 7/30 days, My performance, My rewards. Task cards with Start / Complete / Reschedule / Unable to reach / Escalate. |
| **Reminder engine** | Server-side, idempotent: 24 h before (when applicable), 1 h before, at time, overdue after grace, escalation after SLA. In-app notifications, browser push (VAPID), email (SMTP), WhatsApp placeholder. Snooze, preferences, quiet hours, duplicate prevention, retry with backoff, delivery logs, Asia/Kolkata scheduling. Dismissing a notification never closes a task. |
| **Journey tracking** | Visual timeline per phase, milestone states, progress computed from completed applicable milestones (weighted), expected-vs-actual indicator, follow-up history, consultation history, documents, engagement status, membership days remaining. |
| **Outcome records** | A task closes only with a validated record: contact method & time, responded?, summary (minimum length per task type), barriers, actions agreed, next follow-up, evidence upload. Legitimate non-contact outcomes close as *unable to reach* and auto-schedule a retry; repeated non-response creates a documented outreach review. |
| **Points & gamification** | Versioned reward rules (all example rules from the brief), on-time eligibility, per-rule and global daily caps, milestone-keyed idempotency (retries can't double-earn), fraud signals (copy-paste summaries, bursts, very fast completions, backdating, frequent reschedules) → team-leader evidence review, explained rejections and appeals. No rewards tied to medication changes or glucose/HbA1c outcomes. |
| **Wallet & redemption** | Hash-chained, append-only ledger; available / pending / reserved / redeemed / lifetime balances; redemption reserves points atomically (double-redemption impossible, proven under concurrency); Requested → Under review → Approved → Processing → Paid / Failed / Rejected with clarification requests; manual payout recording with payment reference; monthly budget guard. No money movement, no bank details stored. |
| **Leaderboard & performance** | Weekly/monthly ranking on a fair composite (on-time, completion, documentation quality, verification pass rate) — difficulty-weighted, leave-excluded, non-response-neutral. Five recognition badges. Aggregates only, no patient data. |
| **Command center** | Every founder KPI from the brief, workload distribution, quality & punctuality, reward liability and budget, renewals, patients with no recent contact; filters by employee, team, date range, plan, journey stage, follow-up status; CSV & PDF export. |
| **Escalations** | Configurable rules (unassigned within 4 working hours, onboarding overdue, follow-up missed, repeatedly unreachable, patient-reported concern, clinician-approved threshold). Owner, severity, acknowledgement, actions, resolution, conversation thread. Clinical escalations carry the approved protocol — never an automated diagnosis. |
| **Health monitoring** | HbA1c, glucose (mg/dL or mmol/L), weight, BP, lifestyle logs, medications (record-only). Patient-reported vs verified values clearly separated (badges + hollow/filled markers on charts). Clinician-approved thresholds only. |
| **Collaboration** | Staff messaging with read receipts, patient notes, handover notes, task comments, escalation conversations, @mentions (only delivered to staff who can access the patient). |
| **Admin configuration** | Journey templates (versioned JSON editor), task types, reminder timing, SLAs, roles/permissions, point values & eligibility (versioned), conversion rate, redemption minimum, monthly budget, escalation rules, clinical thresholds & protocol, membership plans, working hours & leave, duplicate rules, integrations, audit log. |
| **Reports** | Patient roster, follow-up activity, employee performance, rewards & liability, redemptions & payouts, escalations — CSV and PDF, every export audited. |

## Screenshots (fictional demo data)

| | |
|---|---|
| ![Founder command center](docs/screenshots/01-founder-command-center.png) | ![Nutritionist dashboard](docs/screenshots/02-nutritionist-dashboard.png) |
| Founder command center | Nutritionist daily dashboard |
| ![Patient journey](docs/screenshots/03-patient-journey.png) | ![Patient health](docs/screenshots/04-patient-health.png) |
| Patient journey timeline & progress | Health trends (patient-reported vs verified) |
| ![Redemption approvals](docs/screenshots/06-redemption-approvals.png) | ![Leaderboard](docs/screenshots/07-leaderboard.png) |
| Redemption approvals & payouts | Fair leaderboard |

More in [docs/screenshots](docs/screenshots).

---

## Quick start (local)

Requirements: **Node.js 22+**, **PostgreSQL 16+**.

```bash
npm install
```

```bash
cp .env.example .env
```

Generate secrets and paste them into `.env` (`ENCRYPTION_KEY`, `BLIND_INDEX_KEY`, `CRON_SECRET`, `GHL_WEBHOOK_SECRET`):

```bash
node -e "for (const k of ['ENCRYPTION_KEY','BLIND_INDEX_KEY','CRON_SECRET','GHL_WEBHOOK_SECRET']) console.log(k + '=' + require('crypto').randomBytes(32).toString('base64'))"
```

Create a **least-privilege** database role (never use a superuser — row-level security would be bypassed):

```bash
psql -U postgres -c "CREATE ROLE qc_app LOGIN PASSWORD 'change-me' NOSUPERUSER NOBYPASSRLS CREATEDB;" -c "CREATE DATABASE quantum_care OWNER qc_app;" -c "CREATE DATABASE quantum_care_test OWNER qc_app;"
```

Apply migrations and load the fictional demo data (set `DEMO_MODE=true` in `.env` to show demo accounts on the login page):

```bash
npm run db:migrate
```

```bash
npm run db:seed
```

Run the web app and, in a second terminal, the background worker:

```bash
npm run dev
```

```bash
npm run worker
```

Open http://localhost:3000.

### Demo accounts (all fictional, password `Demo@2026care`)

| Role | Email |
|---|---|
| Super Admin (Founder) | `founder@quantumcare.demo` |
| Team Leader (Team Alpha / Beta) | `ananya.rao@quantumcare.demo`, `vikram.mehta@quantumcare.demo` |
| Nutritionist / PSM | `priya.sharma@`, `rahul.verma@`, `sneha.iyer@`, `arjun.nair@`, `kavya.reddy@quantumcare.demo` |
| Operations Executive | `meera.joshi@quantumcare.demo` (ops lead), `rohan.gupta@quantumcare.demo` |

The seeder does not insert finished rows — it drives the real services with a simulated clock (≈26 patients registered over 104 days, ~430 follow-ups completed/missed/unreachable, team-leader reviews, redemptions, a clinical concern, a reassignment with handover), so wallets, escalations and reports are produced by production code paths.

### Production without demo data

```bash
npm run db:migrate
```

```bash
npm run create-admin -- --email founder@yourclinic.in --name "Dr Deepak" --password '<strong password>'
```

Then sign in and create teams, employees and plans from **Team Management** and **Settings**.

---

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` / `build` / `start` | Next.js app |
| `npm run worker` | Background scheduler (reminders, deliveries, escalations, journey cycles, membership status, renewal alerts) every `WORKER_INTERVAL_SECONDS` |
| `npm run tick` | Run one scheduler tick (for system cron) |
| `npm run db:migrate` | Apply SQL migrations (warns if the role can bypass RLS) |
| `npm run db:seed` | Load fictional demo data |
| `npm run db:reset` | **Dev only** — drop, migrate, seed |
| `npm run create-admin` | First Super Admin + default configuration |
| `npm run ledger:verify` | Verify every hash chain and wallet balance |
| `npm test` | Automated test suite (needs `DATABASE_URL_TEST`) |
| `npm run test:e2e` | Browser end-to-end workflow against a running app with demo data |
| `npm run typecheck`, `npm run lint` | Static checks |

---

## Testing

`npm test` runs **107 tests in 12 suites** against a real PostgreSQL database using the same non-superuser role as production, so RLS policies and append-only triggers are exercised:

| Suite | Covers |
|---|---|
| `permissions` | Role matrix, service-level authorisation, RLS isolation (raw queries included), forged notification/ledger writes blocked, append-only ledger & audit log, undeletable tasks, leaderboard contains no patient data |
| `journey` | Full roadmap generation, idempotent re-generation (duplicate tasks), non-working-day shifting, late registrations, template versioning, progress maths, 6/12-month continuation, duplicate patients, encrypted phone numbers, workload allocation & leave |
| `tasks-points` | Outcome validation, early-completion guard, on-time awards, duplicate completion, late = no points, unreachable → retry → single award, ad-hoc not eligible, review-gated points + rejection + appeal, approval, copy-paste fraud flag, daily cap, onboarding-within-SLA award, repeated non-response escalation, reschedule fairness, ledger integrity |
| `reminders` | Reminder timing incl. "24 h when applicable", single delivery under concurrent runs, logged-out processing, overdue & team-leader escalation, cancellation on completion, rescheduling, snooze never closes tasks, delivery retry/backoff → failed, unconfigured channels logged as skipped |
| `redemption` | The brief's ₹2,500 → ₹1,500 example, idempotency key, **concurrent double-redemption prevention**, minimums, DB-level overdraft guard, approve→processing→paid, double payment blocked, rejection releases points, DB-level transition guard, **tamper detection** via hash chain |
| `workflow` | The 11-step workflow from the brief end-to-end, including report contents |
| `ghl` | HMAC signature & timestamp, patient + membership + journey creation, replay idempotency, non-Quantum products ignored, renewals update the existing patient, malformed payloads |
| `repeat-tasks` | Finished work stays finished: one open "collect pending information" task per patient, "not available" ends it, at most 3 rounds (consent goes to the operations lead), one outreach review per unreachable streak, documented review resets the streak and resumes contact, completed tasks close their follow-up escalations and overdue alerts, clinical escalations never auto-close |
| `scheduling-rules` | Onboarding call first for late registrations (incl. a start date 3–5 days back and a Saturday-evening registration), one-time repair of patients registered before the fix, no Sunday tasks/deadlines/reminders, Sunday picks refused with a clear message, Saturday retries go to Monday, existing Sunday tasks moved by the scheduler, 15-day review calls counted from the joining date (bulk for October joiners, one open at a time, next one after completion, stop/restart, nutritionists can't change it, stops at membership end) |
| `storage` | Supabase file storage: files encrypted before upload, no overwriting, bad keys refused, files moved from local disk stay readable |
| `imports` | CSV import: quoted names with commas and escaped quotes, unknown plans, repeated phone numbers, missing columns, patients created with the onboarding call first |
| `auth` | Case-insensitive email, generic errors, lockout after 5 attempts with remaining time, admin unlock, deactivated accounts explained only after the correct password |

`npm run test:e2e` drives a real browser through registration → outcome record (+points) → wallet → redemption → approval → payout → report/CSV/PDF (`e2e/workflow.cjs`); `node e2e/crawl.cjs` visits every page as each role and fails on any server or client error.

---

## What is live vs. placeholder

| Integration | Status |
|---|---|
| In-app notifications, scheduler, escalations | **Live** |
| Browser push | **Live once VAPID keys are set** (`npx web-push generate-vapid-keys`); otherwise deliveries are logged as *skipped* |
| Email | **Live once SMTP is configured**; otherwise logged as *skipped* |
| GoHighLevel inbound webhook | **Live endpoint** with HMAC/token auth, idempotency, retries; not yet connected to your GHL account |
| Google Calendar | Private ICS subscription feed is **live**; two-way API sync is a **placeholder** |
| WhatsApp Business API | **Placeholder — not live** (deliveries logged as skipped) |
| Cash payouts | **Manual by design** — recorded with a payment reference; no money is moved |

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — system design, request flow, scheduler, reward engine
- [docs/DATABASE.md](docs/DATABASE.md) — schema, ER diagram, versioning and integrity rules
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — Docker Compose, Vercel/managed Postgres, worker, backups
- [docs/FREE_HOSTING.md](docs/FREE_HOSTING.md) — free setup on Render + Supabase, and moving existing data from another server
- [docs/SECURITY_PRIVACY.md](docs/SECURITY_PRIVACY.md) — RBAC + RLS, encryption, audit, DPDP considerations
- [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md) — GoHighLevel webhook contract, push, email, calendar, WhatsApp

## Troubleshooting sign-in

- **Patients cannot sign in — by design.** Quantum Care OS is for clinic staff only; patients do not have accounts.
- **"Locked" after wrong passwords:** an account locks for 15 minutes after 5 wrong passwords. A Super Admin can clear it at once: *Team management → Employees → Unlock* (or issue a temporary password with *Reset password*).
- **"Deactivated":** shown only after the correct password; re-activate the employee under *Team management → Employees → Edit*.
- **Sign-in does nothing / form rejected behind a proxy or custom domain:** set `APP_URL` to the exact public address (with `https://`), and if the proxy doesn't forward the public host, list it in `ALLOWED_ORIGINS`. Plain `http://` works but shows a warning — use HTTPS for real data.

## Changelog

**2027-01-01 (free hosting)**
- Free hosting on Render + Supabase: `render.yaml` blueprint and step-by-step guide in `docs/FREE_HOSTING.md`.
- Uploaded documents can be stored in a private Supabase Storage bucket (`FILE_STORAGE=supabase`). Files are still encrypted by the app before upload.
- `npm run db:copy`: copies every record from an existing database into a new empty one, all or nothing. It checks each table's row count, applies newer migrations afterwards and verifies the points ledger. Tested locally: the copy was identical to the original in all 51 tables (11,702 rows), including when copying from an older version of the app.
- `npm run files:upload`: moves encrypted documents from a server's disk into Supabase Storage.
- Supabase's root certificate in `certs/`, so database connections check the server's identity (`sslmode=verify-full`).

**2027-01-01**
- Security: upgraded the CSV reader (papaparse 5.7.0 → 5.7.2) for a newly published high-severity advisory (GHSA-2m3w-6mh6-8j3w: specially crafted CSV files could make parsing very slow). Only staff with import permission can upload CSVs. `npm audit --omit=dev` reports no known vulnerabilities.
- Tests: new `imports` suite for CSV import.
- Checked: a clean install from this repository (fresh `npm ci`, empty database, `npm run db:migrate`, build) works and every page loads for every role.

**2026-12-24**
- Fixed: a patient registered more than 3 days after their start date got **no onboarding call** — the system marked every activity dated before registration as "not needed", including the welcome call, so the first task staff saw was a later follow-up. Now the onboarding week starts on the registration day: registration & welcome call first, initial consultation the next working day, and no other journey activity is ever scheduled before these steps (also when a Sunday or an after-hours registration pushes them back). Later activities stay on the membership calendar; those that would overlap the moved onboarding week are marked not needed.
- Repair for patients already affected: active patients registered in the last 30 days whose onboarding steps were all skipped this way get them back automatically (welcome call from the next working slot, consultation the next working day). Their nutritionist is notified, and the change is written to the audit log. If a step really happened outside the system, a team leader can mark it not applicable with a reason.
- New: **review calls on a fixed cycle**. Set *every N days* (7/10/14/15/21/30) on a patient's page (*Review calls* box), or for everyone who joined in a date range (*Patients → Review calls by joining date*). The cycle counts from the joining date; one call is open at a time, the next is created when it's closed, never on a Sunday, never before onboarding, moved a day if the patient already has a call that day, and it stops when the membership ends. Team leaders and the Super Admin can change it; nutritionists see it. Review calls earn no points unless you add the "review_call" task type to a reward rule (*Settings → Rewards*).
- Applied: patients who **joined in October 2026** are set to a review call **every 15 days** automatically when the update is installed (recorded in the audit log).
- New: **no tasks on Sundays** (or any day not ticked in *Settings → Organisation*). Applies to journey activities, retries, follow-ups, outreach reviews, missing-information tasks, review calls, deadlines, reminders and escalations. Picking a Sunday for a reschedule, consultation, ad-hoc task or agreed follow-up shows a clear message. A scheduler job moves any open task still on a Sunday to Monday (same time) and notes it in the task's activity.
- Database migration `0003_review_calls` (run `npm run db:migrate`, then keep the worker running).

**2026-12-10**
- Fixed: "Collect pending onboarding information" was re-created every time it was completed while a detail (e.g. email) was missing. Staff now choose *schedule one follow-up* or *mark as not available*; only one such task is open per patient and the loop stops after 3 rounds (missing consent is handed to the operations lead instead). This also removes a way to earn repeated admin points.
- Fixed: team leaders received a new outreach review and escalation for every further unanswered call. One review per unreachable streak; documenting it resets the streak, resolves the escalation and resumes the paused contact once.
- Fixed: "Follow-up missed", "Onboarding overdue" and "Unassigned patient" escalations, and overdue/reminder alerts, stayed open after the work was done; they now close automatically (clinical escalations never do).
- Fixed: sign-in silently failing on plain-http or proxied deployments (session cookie now follows the real protocol; configurable allowed origins). Clear lockout and deactivation messages, admin **Unlock**, staff-only note on the login page.
- Security: upgraded Next.js 16.4.3 → 16.4.6 (fixes 7 moderate advisories).
- Database migration `0002_info_not_available` (run `npm run db:migrate`).

## Important notes

- **Clinical safety:** the system records and routes information; it never diagnoses, changes medication or promises outcomes. Demo clinical thresholds are **not clinician-approved** — replace them in *Settings → Clinical thresholds* before real use.
- **Compliance:** security controls support, but do not by themselves establish, compliance with the Digital Personal Data Protection Act 2023 or healthcare obligations. Review with qualified legal/compliance advisers (see SECURITY_PRIVACY.md).
- **Rewards:** review reward rules, caps and payouts against applicable payroll and tax requirements before going live.
