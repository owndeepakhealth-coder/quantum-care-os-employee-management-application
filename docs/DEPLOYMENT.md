# Deployment

Quantum Care OS has two processes that share one database:

1. **Web** — `npm run start` (Next.js, port 3000)
2. **Worker** — `npm run worker` (reminders, deliveries, escalations, journey cycles, membership status, renewal alerts)

If you cannot run a long-lived worker, call `POST /api/cron/tick` every minute with `Authorization: Bearer $CRON_SECRET` instead (all jobs are idempotent; overlapping ticks are prevented by an advisory lock).

> **Free option:** Render (web) + Supabase (database and files), including how to move an existing installation's data, is described in [FREE_HOSTING.md](FREE_HOSTING.md).

## Checklist before going live

- [ ] PostgreSQL role for the app is **NOSUPERUSER NOBYPASSRLS** (the migration script warns otherwise)
- [ ] `ENCRYPTION_KEY`, `BLIND_INDEX_KEY` generated, stored in a secret manager and **backed up** — losing them makes encrypted fields and files unreadable
- [ ] `CRON_SECRET`, `GHL_WEBHOOK_SECRET` set (long random values)
- [ ] `APP_URL` set to the public HTTPS URL
- [ ] `DEMO_MODE=false`; demo seed **not** loaded; first admin created with `npm run create-admin`
- [ ] Demo clinical thresholds replaced by clinician-approved values
- [ ] Worker (or cron) running — check *Settings → Integrations & jobs*
- [ ] TLS everywhere (app, database connection with `sslmode=require`)
- [ ] Database backups with point-in-time recovery; file storage backed up
- [ ] Optional: VAPID keys (`npx web-push generate-vapid-keys`), SMTP credentials

## Option A — Docker Compose (self-hosted VM)

```bash
cp .env.example .env
```

Edit `.env`: secrets, `APP_URL`, and set `QC_APP_DB_PASSWORD` to the password you put in `docker/init-db.sql`.

```bash
docker compose up -d db
```

```bash
docker compose run --rm migrate
```

```bash
docker compose run --rm web npm run create-admin -- --email founder@yourclinic.in --name "Dr Deepak" --password '<strong password>'
```

```bash
docker compose up -d web worker
```

Put a TLS-terminating reverse proxy (Caddy, Nginx, a cloud load balancer) in front of port 3000 and forward `X-Forwarded-Host`/`X-Forwarded-For`. Uploaded files live in the `filestore` volume.

> The Docker files are provided but were not exercised in the build environment used to develop this version (Docker was unavailable there); `next build`, migrations, the worker and all tests were run directly on Node 22 + PostgreSQL 16.

## Option B — Vercel (web) + managed PostgreSQL + worker host

1. Create a managed PostgreSQL 16 database (e.g. Supabase, Neon, AWS RDS, Azure). Create the `qc_app` role as above (on Supabase, create a dedicated role — do not use `postgres`, which can bypass RLS).
2. Run migrations from your machine or CI:

   ```bash
   DATABASE_URL="postgres://qc_app:...@host:5432/quantum_care?sslmode=require" npm run db:migrate
   ```
3. Deploy to Vercel with the environment variables from `.env.example`.
4. Scheduling: `vercel.json` registers a per-minute cron on `/api/cron/tick` (Vercel sends `Authorization: Bearer $CRON_SECRET`). Per-minute crons need a paid Vercel plan; otherwise run `npm run worker` on a small always-on host (Railway, Render, Fly.io, a VM) pointing at the same database.
5. **File storage:** the default adapter writes encrypted files to local disk, which is not persistent on serverless platforms. Set `FILE_STORAGE=supabase` with `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` to keep files (still encrypted by the app) in a private Supabase Storage bucket.

## Option C — Single VM without Docker

```bash
npm ci
```

```bash
npm run build
```

```bash
npm run db:migrate
```

Run `npm run start` and `npm run worker` under a process manager (systemd, pm2) behind a TLS reverse proxy.

## Environment variables

See `.env.example` — every variable is documented there. Required: `DATABASE_URL`, `ENCRYPTION_KEY`, `BLIND_INDEX_KEY`, `APP_URL`. Strongly recommended: `CRON_SECRET`, `GHL_WEBHOOK_SECRET`.

`APP_URL` must be the exact address staff type in the browser (e.g. `https://care.example.com`). Sign-in forms are only accepted from that host; if a reverse proxy or second domain doesn't forward the public host (`X-Forwarded-Host`), add it to `ALLOWED_ORIGINS` (comma-separated hostnames). The session cookie is `Secure` automatically when the request arrived over HTTPS (directly or via `X-Forwarded-Proto: https`), so make sure your proxy sends that header.

### Upgrading an existing installation

```bash
git pull            # or unpack the new source
npm ci
npm run db:migrate  # applies any new migrations (safe to re-run)
npm run build
```
Then restart both the web and worker processes.

Migration notes:
- `0002_info_not_available` — "not available" choice for missing onboarding details.
- `0003_review_calls` — adds review-call cycles and the *Review call* task type, sets a 15-day review cycle for active patients who joined in **October 2026** (counted from their joining date; logged in the audit log), and removes Sunday from the stored working days if an admin had added it. The worker then restores missing onboarding steps for recently registered patients, creates the review calls and moves any open task still on a Sunday to Monday within a minute — the worker (or the cron tick) must be running.

## Operations

| Task | How |
|---|---|
| Health check | `GET /api/health` (checks DB connectivity) |
| Scheduler status | *Settings → Integrations & jobs* (recent job runs, **Run now**) |
| Delivery problems | *Settings → Integrations & jobs → Delivery log* |
| Failed GoHighLevel events | Same page → **Retry** |
| Ledger integrity | *Wallet → Redemption approvals → Verify ledger*, or `npm run ledger:verify` |
| Audit | *Settings → Audit log* |
| Key rotation | Plan carefully: re-encrypt `*_enc` columns and files with a migration script before retiring an old key |

## Backups & retention

- Enable automated daily backups with point-in-time recovery on PostgreSQL and test restores quarterly.
- Back up the file storage location and the encryption keys separately from the database.
- Retention/erasure: patient-level anonymisation is available in the patient profile (*Data protection → Anonymise*); define your retention schedule with your compliance adviser and apply it using that function.
