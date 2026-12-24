-- Creates the least-privilege application role. It must NOT be a superuser and must
-- NOT have BYPASSRLS, otherwise row-level security would be silently skipped.
-- Change the password (and keep it in sync with QC_APP_DB_PASSWORD / DATABASE_URL).
CREATE ROLE qc_app LOGIN PASSWORD 'change-me' NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;
ALTER DATABASE quantum_care OWNER TO qc_app;
\c quantum_care
ALTER SCHEMA public OWNER TO qc_app;
