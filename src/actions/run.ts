import "server-only";
import { revalidatePath } from "next/cache";
import { getActor } from "@/server/auth/session";
import { withActor, type Actor, type Tx } from "@/server/db";
import { toActionError, type ActionResult } from "@/server/errors";

/** Wraps a service call: authenticates, runs inside an RLS-scoped transaction, maps errors. */
export async function run<T>(fn: (tx: Tx, actor: Actor) => Promise<T>, message?: string): Promise<ActionResult<T>> {
  const actor = await getActor();
  if (!actor) return { ok: false, error: "Your session has expired. Please sign in again.", code: "UNAUTHENTICATED" };
  try {
    const data = await withActor(actor, (tx) => fn(tx, actor));
    revalidatePath("/", "layout");
    return { ok: true, data, message };
  } catch (e) {
    return toActionError(e);
  }
}
