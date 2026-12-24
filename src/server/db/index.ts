import "server-only";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "./schema";

const globalForDb = globalThis as unknown as { __qcPool?: Pool };

function createPool() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: Number(process.env.DB_POOL_MAX ?? 10) });
  pool.on("error", (err) => console.error("[db] idle client error", err));
  return pool;
}

export const pool = globalForDb.__qcPool ?? createPool();
if (process.env.NODE_ENV !== "production") globalForDb.__qcPool = pool;

export const db = drizzle(pool, { schema, casing: "snake_case" });
export type DB = typeof db;
export type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];

export type Role = (typeof schema.roleEnum.enumValues)[number];
export type ContextRole = Role | "system";

/** Identity on whose behalf a unit of work runs. */
export type Actor = {
  id: string;
  role: Role;
  name: string;
  email: string;
  teamId: string | null;
  isClinician: boolean;
  isOperationsLead: boolean;
  ip?: string | null;
  userAgent?: string | null;
};

async function setContext(tx: Tx, userId: string | null, role: ContextRole) {
  await tx.execute(sql`select set_config('app.user_id', ${userId ?? ""}, true), set_config('app.role', ${role}, true)`);
}

/**
 * Runs `fn` in a transaction whose Postgres session variables identify the actor.
 * Row-level security policies use these to scope every query (defence in depth on
 * top of the service-layer permission checks).
 */
export async function withActor<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await setContext(tx, actor.id, actor.role);
    return fn(tx);
  });
}

/** Runs `fn` as the trusted background system (scheduler, webhooks, seeding). */
export async function withSystem<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await setContext(tx, null, "system");
    return fn(tx);
  });
}

/**
 * Temporarily elevates the current transaction to the system role for a narrowly
 * scoped, already-authorised write that crosses user boundaries (ledger postings,
 * notifications to other staff, escalations). Restores the previous role after.
 */
export async function asSystem<T>(tx: Tx, fn: () => Promise<T>): Promise<T> {
  const res = await tx.execute<{ role: string | null; uid: string | null }>(
    sql`select current_setting('app.role', true) as role, current_setting('app.user_id', true) as uid`,
  );
  const prevRole = res.rows[0]?.role ?? "";
  const prevUid = res.rows[0]?.uid ?? "";
  await tx.execute(sql`select set_config('app.role', 'system', true)`);
  try {
    return await fn();
  } finally {
    try {
      await tx.execute(sql`select set_config('app.role', ${prevRole}, true), set_config('app.user_id', ${prevUid}, true)`);
    } catch {
      /* transaction already aborted — the original error propagates */
    }
  }
}

export { schema };
