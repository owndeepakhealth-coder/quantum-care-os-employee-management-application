/**
 * Copies every record from an existing Quantum Care OS database into a new, empty one
 * (for example when moving from one host to another), so the new server has exactly
 * the same patients, tasks, points ledger, audit log and settings.
 *
 *   npm run db:copy -- --from "postgres://…old…" --to "postgres://…new…"
 *
 * How it works:
 *  1. Reads which migrations the OLD database has, and migrates the NEW database to
 *     exactly that level, so both have the same tables and columns.
 *  2. Copies all rows in one transaction on the new database (all or nothing), in
 *     foreign-key order, from a consistent read-only snapshot of the old database.
 *     Both sides run as the app's "system" context, so row-level security stays on.
 *  3. Checks the row count of every table, moves id counters past the copied rows,
 *     then applies any newer migrations (exactly like a normal upgrade) and verifies
 *     the hash-chained points ledger.
 * The old database is only read, never changed. The new database must be empty.
 * Use the same ENCRYPTION_KEY and BLIND_INDEX_KEY on the new server as on the old one.
 */
import "dotenv/config";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Pool, type PoolClient } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

const BATCH = 500;
type Journal = { entries: { idx: number; when: number; tag: string }[] };

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}
const q = (ident: string) => `"${ident.replace(/"/g, '""')}"`;

async function appliedMigrationTime(c: PoolClient): Promise<number> {
  const exists = await c.query(`select to_regclass('drizzle.__drizzle_migrations') as t`);
  if (!exists.rows[0].t) return 0;
  const r = await c.query(`select coalesce(max(created_at), 0)::bigint as t from drizzle.__drizzle_migrations`);
  return Number(r.rows[0].t);
}

async function migrateTo(url: string, journal: Journal, upToWhen: number | null) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "qc-migrations-"));
  try {
    await cp(path.resolve("drizzle"), dir, { recursive: true });
    const entries = upToWhen === null ? journal.entries : journal.entries.filter((e) => e.when <= upToWhen);
    await writeFile(path.join(dir, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }, null, 2));
    const pool = new Pool({ connectionString: url, max: 1 });
    try {
      await migrate(drizzle(pool), { migrationsFolder: dir });
    } finally {
      await pool.end();
    }
    return entries.length;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Tables of the public schema, parents before children. */
async function tablesInOrder(c: PoolClient): Promise<string[]> {
  const tables = (await c.query(`select tablename from pg_tables where schemaname = 'public' order by tablename`)).rows.map((r) => r.tablename as string);
  const deps = (await c.query(`
    select distinct cl.relname as child, pl.relname as parent
    from pg_constraint k
    join pg_class cl on cl.oid = k.conrelid join pg_namespace cn on cn.oid = cl.relnamespace
    join pg_class pl on pl.oid = k.confrelid
    where k.contype = 'f' and cn.nspname = 'public' and k.conrelid <> k.confrelid`)).rows as { child: string; parent: string }[];
  const order: string[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (t: string) => {
    if (state.get(t) === "done") return;
    if (state.get(t) === "visiting") throw new Error(`Circular foreign keys around table ${t}; cannot order the copy`);
    state.set(t, "visiting");
    for (const d of deps) if (d.child === t && tables.includes(d.parent)) visit(d.parent);
    state.set(t, "done");
    order.push(t);
  };
  tables.forEach(visit);
  return order;
}

async function columns(c: PoolClient, table: string): Promise<string[]> {
  const r = await c.query(
    `select column_name from information_schema.columns where table_schema = 'public' and table_name = $1 and is_generated = 'NEVER' order by ordinal_position`,
    [table],
  );
  return r.rows.map((x) => x.column_name as string);
}

async function main() {
  const fromUrl = arg("from") ?? process.env.FROM_DATABASE_URL;
  const toUrl = arg("to") ?? process.env.TO_DATABASE_URL;
  if (!fromUrl || !toUrl) throw new Error('Usage: npm run db:copy -- --from "<old database URL>" --to "<new database URL>"');
  if (fromUrl === toUrl) throw new Error("--from and --to are the same database");
  const journal = JSON.parse(await readFile(path.resolve("drizzle/meta/_journal.json"), "utf8")) as Journal;

  const src = new Pool({ connectionString: fromUrl, max: 1 });
  const dst = new Pool({ connectionString: toUrl, max: 1 });
  const s = await src.connect();
  let d: PoolClient | null = null;
  try {
    // ── 1. Match schema levels ────────────────────────────────────────────
    const srcLevel = await appliedMigrationTime(s);
    if (!srcLevel) throw new Error("The old database has no Quantum Care OS migrations");
    const known = journal.entries.filter((e) => e.when <= srcLevel);
    if (!known.length || known.at(-1)!.when !== srcLevel) throw new Error("The old database has migrations this version does not know; update the code first");
    const check = await dst.connect();
    try {
      const dstLevel = await appliedMigrationTime(check);
      if (dstLevel > srcLevel) throw new Error("The new database is already newer than the old one. Start from an empty database.");
      const role = (await check.query(`select rolsuper, rolbypassrls from pg_roles where rolname = current_user`)).rows[0];
      if (role?.rolsuper || role?.rolbypassrls) console.warn("⚠️  The new database user bypasses row-level security; use the dedicated app role (qc_app).");
    } finally {
      check.release();
    }
    const level = await migrateTo(toUrl, journal, srcLevel);
    console.log(`✓ New database prepared at the old database's version (${known.at(-1)!.tag}, ${level} migrations)`);
    d = await dst.connect();

    const order = await tablesInOrder(d);
    const users = await d.query(`select count(*)::int as n from users`);
    if (users.rows[0].n > 0) throw new Error("The new database already has users in it. Copy only into an empty database.");

    // ── 2. Copy everything in one transaction ────────────────────────────
    await s.query(`begin isolation level repeatable read read only`);
    await s.query(`select set_config('app.role', 'system', true), set_config('app.user_id', '', true)`);
    await d.query(`begin`);
    await d.query(`select set_config('app.role', 'system', true), set_config('app.user_id', '', true)`);

    const report: { table: string; rows: number }[] = [];
    for (const table of order) {
      const srcExists = (await s.query(`select to_regclass($1) as t`, [`public.${q(table)}`])).rows[0].t;
      if (!srcExists) continue;
      // Rows a migration inserted into the fresh database (e.g. built-in task types)
      // are replaced by the old database's own copies, which already include them.
      const pre = (await d.query(`select count(*)::int as n from ${q(table)}`)).rows[0].n;
      if (pre > 0) {
        await d.query(`alter table ${q(table)} disable trigger user`);
        await d.query(`delete from ${q(table)}`);
        await d.query(`alter table ${q(table)} enable trigger user`);
      }
      const dstCols = await columns(d, table);
      const srcCols = new Set(await columns(s, table));
      const cols = dstCols.filter((c) => srcCols.has(c));
      const colList = cols.map(q).join(", ");
      const total = (await s.query(`select count(*)::int as n from ${q(table)}`)).rows[0].n;
      for (let offset = 0; offset < total; offset += BATCH) {
        const rows = await s.query(`select coalesce(json_agg(t), '[]'::json) as j from (select ${colList} from ${q(table)} order by ctid limit ${BATCH} offset ${offset}) t`);
        await d.query(`insert into ${q(table)} (${colList}) select ${colList} from json_populate_recordset(null::${q(table)}, $1::json)`, [JSON.stringify(rows.rows[0].j)]);
      }
      const copied = (await d.query(`select count(*)::int as n from ${q(table)}`)).rows[0].n;
      if (copied !== total) throw new Error(`Row count mismatch in ${table}: old ${total}, new ${copied}`);
      report.push({ table, rows: total });

      // Move id counters past the copied rows.
      for (const col of cols) {
        const seq = (await d.query(`select pg_get_serial_sequence($1, $2) as s`, [`public.${q(table)}`, col])).rows[0].s;
        if (seq) await d.query(`select setval($1, coalesce((select max(${q(col)}) from ${q(table)}), 0) + 1, false)`, [seq]);
      }
    }
    await d.query(`commit`);
    await s.query(`commit`);
    const totalRows = report.reduce((a, r) => a + r.rows, 0);
    console.log(`✓ Copied ${totalRows} rows across ${report.length} tables; every table's row count matches`);
    for (const r of report.filter((x) => x.rows > 0)) console.log(`   ${r.table.padEnd(34)} ${r.rows}`);
  } catch (e) {
    await d?.query(`rollback`).catch(() => {});
    await s.query(`rollback`).catch(() => {});
    throw e;
  } finally {
    s.release();
    d?.release();
    await src.end();
    await dst.end();
  }

  // ── 3. Newer migrations + ledger check on the new database ──────────────
  const all = await migrateTo(toUrl, journal, null);
  console.log(`✓ New database upgraded to the current version (${all} migrations)`);
  process.env.DATABASE_URL = toUrl;
  const { withSystem, pool } = await import("../src/server/db");
  const { verifyLedger } = await import("../src/server/services/rewards");
  const r = await withSystem((tx) => verifyLedger(tx));
  await pool.end();
  if (!r.ok) throw new Error(`Points ledger check failed on the new database:\n${r.problems.join("\n")}`);
  console.log(`✓ Points ledger verified on the new database: ${r.entries} entries, ${r.wallets} wallets`);
  console.log("Done. Point the app's DATABASE_URL at the new database, using the same ENCRYPTION_KEY and BLIND_INDEX_KEY.");
}

main().catch((e) => {
  console.error(`✗ ${(e as Error).message}`);
  process.exit(1);
});
