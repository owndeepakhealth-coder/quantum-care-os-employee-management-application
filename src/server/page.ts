import "server-only";
import { notFound, redirect } from "next/navigation";
import { requireActor } from "./auth/session";
import { withActor, type Actor, type Tx } from "./db";
import { AppError } from "./errors";
import { can, type Permission } from "./auth/permissions";

/** Loads page data inside an RLS-scoped transaction for the signed-in user. */
export async function load<T>(fn: (tx: Tx, actor: Actor) => Promise<T>): Promise<{ actor: Actor; data: T }> {
  const actor = await requireActor();
  if (actor.mustChangePassword) redirect("/account?force=1");
  try {
    const data = await withActor(actor, (tx) => fn(tx, actor));
    return { actor, data };
  } catch (e) {
    if (e instanceof AppError && (e.code === "NOT_FOUND" || e.code === "FORBIDDEN")) notFound();
    throw e;
  }
}

export async function perms(tx: Tx, actor: Actor, list: Permission[]) {
  const out: Partial<Record<Permission, boolean>> = {};
  for (const p of list) out[p] = await can(tx, actor, p);
  return out as Record<Permission, boolean>;
}
