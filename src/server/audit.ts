import type { Actor, Tx } from "./db";
import { auditLogs } from "./db/schema";

type AuditInput = {
  action: string;
  entityType: string;
  entityId?: string | null;
  summary: string;
  before?: unknown;
  after?: unknown;
};

/** Appends to the immutable audit log (UPDATE/DELETE blocked by DB trigger). */
export async function audit(tx: Tx, actor: Actor | null, input: AuditInput) {
  await tx.insert(auditLogs).values({
    actorId: actor?.id ?? null,
    actorRole: actor?.role ?? "system",
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId ?? null,
    summary: input.summary,
    before: (input.before ?? null) as object | null,
    after: (input.after ?? null) as object | null,
    ip: actor?.ip ?? null,
    userAgent: actor?.userAgent?.slice(0, 300) ?? null,
  });
}
