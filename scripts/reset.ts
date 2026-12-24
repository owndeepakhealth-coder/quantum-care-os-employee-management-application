/** DEV ONLY: drops all tables in the configured database. Refuses to run in production. */
import "dotenv/config";
import { Pool } from "pg";

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to reset a production database.");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  await pool.query("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;");
  console.log("✓ Database reset");
  await pool.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
