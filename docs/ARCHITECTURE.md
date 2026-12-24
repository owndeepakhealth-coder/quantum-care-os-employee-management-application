# Architecture

## Overview

```mermaid
flowchart LR
  subgraph Clients
    B[Staff browser<br/>desktop & mobile]
    GHL[GoHighLevel]
    CRON[Platform cron]
    CAL[Calendar app]
  end
  subgraph App["Next.js 16 app (Node runtime)"]
    PX[proxy.ts<br/>signed-out redirect]
    RSC[Server Components<br/>pages & dashboards]
    SA[Server Actions<br/>validated mutations]
    API[Route handlers<br/>/api/*]
    SVC[Service layer<br/>src/server/services]
  end
  W[Worker process<br/>npm run worker]
  PG[(PostgreSQL 16<br/>RLS + triggers)]
  FS[(Encrypted file store)]
  PUSH[Web Push / SMTP]

  B --> PX --> RSC --> SVC
  B --> SA --> SVC
  B --> API --> SVC
  GHL -- signed webhook --> API
  CRON -- Bearer CRON_SECRET --> API
  CAL -- private ICS token --> API
  W --> SVC
  SVC --> PG
  SVC --> FS
  SVC --> PUSH
```

| Layer | Technology | Responsibility |
|---|---|---|
| UI | Next.js 16 App Router, React 19, Tailwind CSS v4, shadcn/ui (Radix), Recharts, next-themes | Server-rendered pages; small client islands for dialogs, charts, polling |
| Mutations | Server Actions (`src/actions/*`) | Authenticate → run service in an RLS-scoped transaction → map errors → revalidate |
| Domain | `src/server/services/*` | All business rules, validation (zod), permissions, auditing |
| Data | PostgreSQL 16 via Drizzle ORM (`node-postgres`) | Normalised schema, RLS policies, append-only triggers, check constraints |
| Jobs | `src/server/jobs/scheduler.ts` | Working-day clean-up (moves open tasks off Sundays/days off), reminders, deliveries, escalations, journey cycles, recurring review calls, membership status, renewal alerts |
| Working days | `src/server/workdays.ts` | One set of rules used by every scheduler of work: next working day, earliest slot inside working hours, validation of dates people pick |
| Auth | Own session auth (`src/server/auth`) | scrypt passwords, opaque session tokens (only SHA-256 stored), lockout, idle/absolute expiry |

**Why custom auth instead of Supabase Auth?** It keeps the system deployable on any PostgreSQL (managed or self-hosted) with no external identity dependency, and lets the database session variables used by RLS be set from the same trusted server. The session module is small and isolated (`src/server/auth/core.ts`), so Supabase Auth / an SSO provider can replace it later: only `resolveSession()` needs to return an `Actor`.

## Request flow and authorisation

1. `proxy.ts` redirects requests without a session cookie to `/login` (fast path only).
2. Every page calls `load()` / every action calls `run()`; both resolve the session from the database (`resolveSession`) and reject inactive users.
3. Work runs in `withActor(actor, tx => …)`: a transaction that first executes
   `set_config('app.user_id', …, true), set_config('app.role', …, true)`.
4. Service functions check **action permissions** (`requirePermission`, configurable per role).
5. PostgreSQL **row-level security** independently scopes every read and write on patient-linked, reward and notification tables using those session variables — so a missing `WHERE` clause in application code cannot leak another team's patients.
6. Cross-user writes that are already authorised (posting points, notifying a team leader, creating an escalation) run inside `asSystem(tx, …)`, a narrowly scoped elevation within the same transaction.
7. Server Actions additionally get Next.js's built-in Origin check (CSRF); mutating API routes check `Origin` explicitly.

## Patient journey engine

- Templates (`journey_templates`) have immutable **versions** (`journey_template_versions.definition` JSON: phases + milestones with day, role, priority, repeat rule, focus checklist, onboarding flag, weight).
- `generateJourney()` expands milestones into `journey_milestones` and `tasks`, each with a deterministic dedupe key (`journey:<id>:<key>:<occurrence>`) and `ON CONFLICT DO NOTHING`, so re-running is harmless.
- Tasks carry `scheduled_at`, `due_at`, `original_due_at` and `on_time_basis_due_at` (the deadline used for points, which only moves for patient- or clinically-driven reschedules).
- Progress = Σ weight(completed applicable milestones) / Σ weight(applicable milestones). Not-applicable milestones (e.g. lab review when not indicated) are excluded.
- Onboarding first: in the first cycle the onboarding steps are placed first, each on its own working day after the previous one, and no other activity may be scheduled on or before the day of the last onboarding step. A late registration (start date in the past) moves the onboarding phase to start on the registration day; later activities keep their membership dates, and those overlapping the moved onboarding week become not applicable.
- Review calls (`services/review-calls.ts`): optional per-patient cycle (`patients.review_call_every_days`, counted from `review_call_start_date`). The scheduler keeps exactly one open review call per patient, created on the next cycle date (working day, after onboarding, shifted past same-day calls) until the membership ends.
- Cycle continuation: at the day-90 review the nutritionist chooses repeat / transition / close; otherwise the scheduler continues active 6/12-month memberships with the plan's continuation template.

## Reminder & notification pipeline

```mermaid
sequenceDiagram
  participant S as Service (task created / rescheduled)
  participant R as reminders table
  participant W as Worker tick
  participant N as notifications
  participant D as notification_deliveries
  S->>R: insert 24h / 1h / at-time / overdue / escalation rows (unique per task+kind+due)
  W->>R: select due rows → lock each FOR UPDATE SKIP LOCKED
  W->>W: skip if task closed, rescheduled (due snapshot changed) or stale
  W->>N: insert notification (unique dedupe key) / create escalation
  N->>D: queue push / email / WhatsApp per preferences & quiet hours
  W->>D: send with retry + exponential backoff; log sent / skipped / failed
```

All steps are idempotent, so the tick can run every minute from the worker, from a platform cron (`/api/cron/tick`), or both — an advisory lock prevents overlapping ticks.

## Reward engine and ledger

```mermaid
flowchart TD
  A[Outcome recorded] --> B{Assignee completed it?}
  B -- no --> X[No points]
  B -- yes --> C{Journey/system task & outcome = completed?}
  C -- no --> X2[No points · no penalty]
  C -- yes --> D[For each active rule version matching task type]
  D --> E{On time? documentation complete?}
  E -- no --> X3[Skipped with reason]
  E -- yes --> F{Review required or fraud flags?}
  F -- yes --> P[award_pending]
  F -- no --> Q[award_confirmed]
  P & Q --> G[Daily caps] --> H["postLedger(): lock wallet row, idempotency key, seq+1, hash chain, update balances (CHECK ≥ 0)"]
```

Ledger entry types: `award_pending`, `award_confirmed`, `confirm_pending`, `reject_pending`, `reserve`, `release`, `redeem`, `adjustment`, `appeal_award`. Wallet balances are a cache verifiable from the ledger (`npm run ledger:verify`).

## Scoring fairness

Composite = 40 % on-time rate + 20 % completion rate + 25 % documentation quality + 15 % verification pass rate, where rates are weighted by task-type difficulty, tasks due during approved leave are excluded, documented non-response/escalation counts as handled, and employees with fewer than 5 due tasks are listed but not ranked.

## Directory map

```
src/
  app/(auth)/login           sign-in
  app/(app)/…                all authenticated pages
  app/api/…                  cron, webhook, files, reports, push, calendar, export, health
  actions/                   server actions (thin wrappers)
  components/                UI (ui/ = shadcn/ui components)
  lib/                       time-zone & formatting helpers (shared)
  server/
    auth/                    sessions, passwords, permissions
    db/                      schema.ts, client, RLS context helpers
    services/                domain services
    jobs/scheduler.ts        background jobs
    seed/base.ts, defaults.ts default configuration
drizzle/                     SQL migrations (0001_security.sql = RLS, triggers)
scripts/                     migrate, seed, worker, tick, verify-ledger, create-admin
tests/                       vitest suites
e2e/                         Playwright workflow & crawl scripts
```
