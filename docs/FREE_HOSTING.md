# Free hosting: Render + Supabase

This setup runs Quantum Care OS at no monthly cost, and it's how the clinic moves off AWS:

| Part | Service (free plan) | Notes |
|---|---|---|
| Web app | **Render** web service, Singapore region | `render.yaml` in this repository |
| Database | **Supabase** PostgreSQL, Mumbai region (ap-south-1) | the app connects as its own restricted role `qc_app` |
| Uploaded documents | **Supabase Storage**, private bucket `patient-files` | files are encrypted by the app before upload |
| Reminders and escalations | An external every-minute call to `/api/cron/tick` (for example cron-job.org) | also keeps the free Render service awake |

> Status: the app-side changes (Supabase file storage, database certificate checking, the Render blueprint and the copy tools) are built and tested locally. The Supabase and Render steps below follow those services' documentation but have **not yet been run against live accounts**. Adjust them if a step has changed.

## Free-plan limits to know

- **Render free** sleeps after 15 minutes without traffic, and waking takes about a minute. The every-minute reminder call keeps it awake. 750 free hours a month is enough for one service running all month. Free services **cannot send email over SMTP** (ports 465 and 587 are blocked), so email delivery needs a paid instance or an HTTPS email API. In-app and push notifications are unaffected.
- **Supabase free** gives a 500 MB database and 1 GB of file storage. It pauses a project after 7 days without activity; the reminder call prevents that. **There are no automatic backups on the free plan**, so take regular manual backups (see below).
- Neither includes support or an uptime guarantee.
- **Vercel's free (Hobby) plan isn't suitable:** its terms allow only personal, non-commercial use, and its free scheduler runs once a day.

## 1. Supabase

1. Create a project in the **South Asia (Mumbai)** region. Save the database password in a password manager.
2. In the SQL editor, create the app's role. It must not be able to bypass row-level security:
   ```sql
   create role qc_app login password '<long random password>' nosuperuser nobypassrls nocreaterole nocreatedb;
   grant usage, create on schema public to qc_app;
   grant create on database postgres to qc_app;
   ```
3. **Storage:** create a **private** bucket named `patient-files`.
4. **Data API:** turn it off (Project settings → Data API). The app talks to the database directly and doesn't need it.
5. **Connection string:** in Connect, choose **Session pooler**. Use the role `qc_app.<project-ref>`, and add certificate checking with the Supabase root certificate kept in this repository:
   ```
   postgresql://qc_app.<project-ref>:<password>@<pooler-host>:5432/postgres?sslmode=verify-full&sslrootcert=certs/supabase-prod-ca-2021.crt
   ```
   Use the session pooler, port 5432. It works over IPv4, and the scheduler needs session-level locks, which the transaction pooler (port 6543) doesn't support.
6. Note the **Project URL** (`SUPABASE_URL`) and a **secret API key** (`SUPABASE_SERVICE_KEY`). The key is server-only: never put it in a browser or share it.

## 2. Bring the existing data across

Run this on a machine that can reach **both** databases, normally the old server:

```bash
git pull
```

```bash
npm ci
```

```bash
npm run db:copy -- --from "<old DATABASE_URL>" --to "<new Supabase DATABASE_URL>"
```

This tool:
- only reads the old database;
- prepares the new database at the old database's version;
- copies every table in one all-or-nothing transaction, checks each table's row count, and moves id counters forward;
- applies any newer migrations, as a normal upgrade does;
- verifies the points ledger.

It refuses to copy into a database that already has users.

Then copy the uploaded documents (they stay encrypted):

```bash
SUPABASE_URL=... SUPABASE_SERVICE_KEY=... npm run files:upload -- ./storage
```

Copy these values from the old server's `.env` into Render:
- `ENCRYPTION_KEY` and `BLIND_INDEX_KEY`. They **must** be the same as before, or patient contact details and documents can't be read.
- `GHL_WEBHOOK_SECRET` and the VAPID keys, if they were set.

**Starting fresh instead:** generate new keys, then create the first admin with `npm run create-admin` against the new database.

## 3. Render

1. New → **Blueprint** → connect this repository. Render reads `render.yaml`.
2. Fill in the values it asks for:
   - `DATABASE_URL`: the Supabase connection string from step 1.
   - `APP_URL`: `https://care.drdeepak.info`.
   - `ALLOWED_ORIGINS`: the `onrender.com` host Render gives the service.
   - The keys from step 2.
   - `SUPABASE_URL` and `SUPABASE_SERVICE_KEY`.
3. Deploy. Each start applies pending migrations before starting the app. Check `https://<service>.onrender.com/api/health`.

## 4. Reminders every minute

Create an every-minute job at a free scheduler (for example cron-job.org):

- URL: `https://care.drdeepak.info/api/cron/tick`, method GET.
- Header: `Authorization: Bearer <CRON_SECRET>`. Render generated `CRON_SECRET`; it's in the service's Environment tab.

Check *Settings → Integrations & jobs* in the app: job runs should appear every minute.

## 5. Domain

In Render, add the custom domain `care.drdeepak.info`. At whoever manages the DNS for `drdeepak.info`, set a `CNAME` record for `care` pointing to the service's `onrender.com` host. Render issues the HTTPS certificate itself.

## 6. Switch off the old server

Keep the old server until the new one has run properly for a few days. Then take a final backup and shut down its resources, so it stops billing.

## Backups (free plan)

Supabase's free plan keeps no backups. Take one regularly from any machine with PostgreSQL tools, and store it somewhere safe and encrypted:

```bash
pg_dump --no-owner --format=custom "<Supabase DATABASE_URL>" > quantum-care-$(date +%F).dump
```

Keep `ENCRYPTION_KEY` and `BLIND_INDEX_KEY` backed up separately. Without them, a backup can't be read.
