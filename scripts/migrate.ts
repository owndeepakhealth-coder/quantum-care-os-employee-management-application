/**
 * Applies SQL migrations in ./drizzle and checks that the connected role cannot
 * bypass row-level security.  Usage: npm run db:migrate
 */
import "dotenv/config";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

async function main() {
  const url = process.env.MIGRATE_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool);
  const role = await pool.query("select rolname, rolsuper, rolbypassrls from pg_roles where rolname = current_user");
  const r = role.rows[0];
  if (r?.rolsuper || r?.rolbypassrls) {
    console.warn(`\n⚠️  Connected as "${r.rolname}" which bypasses row-level security. Use a dedicated NOSUPERUSER NOBYPASSRLS role for the app.\n`);
  }
  await migrate(db, { migrationsFolder: "./drizzle" });
  console.log("✓ Migrations applied");
  await pool.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
