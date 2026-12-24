import { config } from "dotenv";
import { Pool } from "pg";

export default async function setup() {
  config();
  const url = process.env.DATABASE_URL_TEST;
  if (!url) throw new Error("DATABASE_URL_TEST is not set");
  const pool = new Pool({ connectionString: url, max: 1 });
  const role = await pool.query("select rolsuper, rolbypassrls from pg_roles where rolname = current_user");
  if (role.rows[0]?.rolsuper || role.rows[0]?.rolbypassrls) throw new Error("Tests must run as a NOSUPERUSER NOBYPASSRLS role so row-level security is exercised.");
  await pool.end();
}
