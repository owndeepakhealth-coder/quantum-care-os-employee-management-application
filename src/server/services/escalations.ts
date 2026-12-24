import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { asSystem, type Actor, type Tx } from "../db";
import { employees, escalationRules, escalations, patients, teams, users } from "../db/schema";
import { notify } from "./notifications";
import { requirePermission } from "../auth/permissions";
import { forbidden, invalid, notFound } from "../errors";
import { audit } from "../audit";

type Severity = "low" | "medium" | "high" | "critical";

export async function getRule(tx: Tx, code: string) {
  const [r] = await tx.select().from(escalationRules).where(eq(escalationRules.code, code));
  return r ?? null;
}

async function superAdmins(tx: Tx) {
  return (await tx.select({ id: users.id }).from(users).where(and(eq(users.role, "super_admin"), eq(users.isActive, true)))).map((r) => r.id);
}

/** Resolves who owns an escalation for a given notify role. */
export async function resolveOwner(tx: Tx, notifyRole: string, ctx: { patientId?: string | null; employeeId?: string | null }): Promise<string | null> {
  if (notifyRole === "team_leader") {
    let leader: string | null = null;
    if (ctx.patientId) {
      const [p] = await tx.select({ teamId: patients.teamId, nid: patients.assignedNutritionistId }).from(patients).where(eq(patients.id, ctx.patientId));
      if (p?.teamId) leader = (await tx.select({ l: teams.leaderId }).from(teams).where(eq(teams.id, p.teamId)))[0]?.l ?? null;
      if (!leader && p?.nid) ctx.employeeId ??= p.nid;
    }
    if (!leader && ctx.employeeId) {
      const [e] = await tx.select({ l: teams.leaderId }).from(employees).innerJoin(teams, eq(teams.id, employees.teamId)).where(eq(employees.userId, ctx.employeeId));
      leader = e?.l ?? null;
    }
    if (leader && leader !== ctx.employeeId) return leader;
    return (await superAdmins(tx))[0] ?? null;
  }
  if (notifyRole === "operations_lead") {
    const [lead] = await tx
      .select({ id: users.id })
      .from(employees)
      .innerJoin(users, eq(users.id, employees.userId))
      .where(and(eq(employees.isOperationsLead, true), eq(users.isActive, true)));
    return lead?.id ?? (await superAdmins(tx))[0] ?? null;
  }
  if (notifyRole === "clinician") {
    const [c] = await tx
      .select({ id: users.id })
      .from(employees)
      .innerJoin(users, eq(users.id, employees.userId))
      .where(and(eq(employees.isClinician, true), eq(users.isActive, true)));
    return c?.id ?? (await superAdmins(tx))[0] ?? null;
  }
  return (await superAdmins(tx))[0] ?? null;
}

export type CreateEscalationInput = {
  type: string;
  category?: "operational" | "clinical";
  severity: Severity;
  reason: string;
  patientId?: string | null;
  taskId?: string | null;
  ruleCode?: string | null;
  ownerId?: string | null;
  notifyRole?: string;
  details?: Record<string, unknown>;
  protocolSteps?: string[];
  dedupeKey: string;
  createdBy?: string | null;
};

/** Idempotent: an escalation with the same dedupeKey is created once. */
export async function createEscalation(tx: Tx, input: CreateEscalationInput, now = new Date()) {
  return asSystem(tx, async () => {
    const ownerId = input.ownerId ?? (await resolveOwner(tx, input.notifyRole ?? "team_leader", { patientId: input.patientId }));
    const [e] = await tx
      .insert(escalations)
      .values({
        category: input.category ?? "operational",
        type: input.type,
        severity: input.severity,
        reason: input.reason,
        patientId: input.patientId ?? null,
        taskId: input.taskId ?? null,
        ruleCode: input.ruleCode ?? null,
        ownerId,
        details: input.details ?? null,
        protocolSteps: input.protocolSteps ?? [],
        dedupeKey: input.dedupeKey,
        createdBy: input.createdBy ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({ target: escalations.dedupeKey })
      .returning();
    if (!e) return null;
    const recipients = new Set<string>();
    if (ownerId) recipients.add(ownerId);
    if (input.severity === "critical") for (const id of await superAdmins(tx)) recipients.add(id);
    for (const uid of recipients) {
      await notify(
        tx,
        {
          userId: uid,
          category: "escalation",
          title: `${input.category === "clinical" ? "Clinical" : "Escalation"} (${input.severity}): ${labelFor(input.type)}`,
          body: input.reason,
          previewText: `A ${input.severity} ${input.category === "clinical" ? "clinical " : ""}escalation needs your attention.`,
          link: `/escalations?open=${e.id}`,
          patientId: input.patientId ?? null,
          taskId: input.taskId ?? null,
          priority: input.severity === "critical" ? "urgent" : input.severity === "high" ? "high" : "normal",
          dedupeKey: `escalation:${e.id}:${uid}`,
        },
        now,
      );
    }
    return e;
  });
}

export function labelFor(type: string) {
  const map: Record<string, string> = {
    unassigned_patient: "Patient not assigned within SLA",
    onboarding_overdue: "Onboarding overdue",
    followup_missed: "Follow-up missed beyond SLA",
    repeated_unreachable: "Patient repeatedly unreachable",
    clinical_concern: "Patient-reported concerning symptom",
    threshold_alert: "Clinical threshold alert",
    task_escalated: "Task escalated by staff",
    onboarding_info_pending: "Onboarding details still pending",
    manual: "Manual escalation",
  };
  return map[type] ?? type.replace(/_/g, " ");
}

export async function listEscalations(tx: Tx, actor: Actor, opts: { status?: "open" | "resolved" | "all"; mine?: boolean } = {}) {
  // Row-level security scopes visible escalations per role (own patients, team, operational, all).
  void requirePermission;
  const where = [];
  if (opts.status === "open" || !opts.status) where.push(inArray(escalations.status, ["open", "acknowledged", "in_progress"]));
  if (opts.status === "resolved") where.push(eq(escalations.status, "resolved"));
  if (opts.mine) where.push(eq(escalations.ownerId, actor.id));
  return tx
    .select({
      e: escalations,
      patientName: patients.fullName,
      patientCode: patients.patientCode,
      ownerName: users.fullName,
    })
    .from(escalations)
    .leftJoin(patients, eq(patients.id, escalations.patientId))
    .leftJoin(users, eq(users.id, escalations.ownerId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(sql`case ${escalations.severity} when 'critical' then 0 when 'high' then 1 when 'medium' then 2 else 3 end`, desc(escalations.createdAt))
    .limit(300);
}

async function loadOwned(tx: Tx, actor: Actor, id: string) {
  const [e] = await tx.select().from(escalations).where(eq(escalations.id, id)).for("update");
  if (!e) throw notFound();
  const canManage = actor.role === "super_admin" || e.ownerId === actor.id;
  if (!canManage) throw forbidden("Only the escalation owner or a Super Admin can update this escalation.");
  return e;
}

export async function acknowledgeEscalation(tx: Tx, actor: Actor, id: string, now = new Date()) {
  const e = await loadOwned(tx, actor, id);
  if (e.status !== "open") return e;
  await tx.update(escalations).set({ status: "acknowledged", acknowledgedBy: actor.id, acknowledgedAt: now, updatedAt: now }).where(eq(escalations.id, id));
  await audit(tx, actor, { action: "escalation.acknowledge", entityType: "escalation", entityId: id, summary: "Acknowledged escalation" });
}

export async function recordEscalationAction(tx: Tx, actor: Actor, id: string, action: string, now = new Date()) {
  if (action.trim().length < 5) throw invalid("Describe the action taken.");
  const e = await loadOwned(tx, actor, id);
  if (e.status === "resolved") throw invalid("Escalation is already resolved.");
  const actionLog = `${e.actionTaken ? e.actionTaken + "\n" : ""}[${now.toISOString()}] ${actor.name}: ${action.trim()}`;
  await tx
    .update(escalations)
    .set({ status: "in_progress", actionTaken: actionLog, acknowledgedBy: e.acknowledgedBy ?? actor.id, acknowledgedAt: e.acknowledgedAt ?? now, updatedAt: now })
    .where(eq(escalations.id, id));
  await audit(tx, actor, { action: "escalation.action", entityType: "escalation", entityId: id, summary: "Recorded escalation action", after: { action } });
}

export async function resolveEscalation(tx: Tx, actor: Actor, id: string, resolution: string, now = new Date()) {
  if (resolution.trim().length < 5) throw invalid("A resolution note is required.");
  const e = await loadOwned(tx, actor, id);
  if (e.status === "resolved") return;
  await tx
    .update(escalations)
    .set({ status: "resolved", resolution: resolution.trim(), resolvedBy: actor.id, resolvedAt: now, acknowledgedBy: e.acknowledgedBy ?? actor.id, acknowledgedAt: e.acknowledgedAt ?? now, updatedAt: now })
    .where(eq(escalations.id, id));
  await audit(tx, actor, { action: "escalation.resolve", entityType: "escalation", entityId: id, summary: "Resolved escalation", after: { resolution } });
}

export async function reassignEscalation(tx: Tx, actor: Actor, id: string, ownerId: string, now = new Date()) {
  if (actor.role !== "super_admin") throw forbidden("Only a Super Admin can reassign escalations.");
  const [e] = await tx.select().from(escalations).where(eq(escalations.id, id));
  if (!e) throw notFound();
  await tx.update(escalations).set({ ownerId, updatedAt: now }).where(eq(escalations.id, id));
  await notify(tx, { userId: ownerId, category: "escalation", title: `Escalation assigned to you: ${labelFor(e.type)}`, body: e.reason, previewText: "An escalation was assigned to you.", link: `/escalations?open=${id}`, dedupeKey: `escalation:${id}:reassign:${ownerId}:${now.getTime()}`, priority: "high" }, now);
  await audit(tx, actor, { action: "escalation.reassign", entityType: "escalation", entityId: id, summary: "Reassigned escalation owner", before: { ownerId: e.ownerId }, after: { ownerId } });
}

/**
 * Closes open escalations whose cause has gone away (e.g. the overdue task was completed,
 * the outreach review was documented, onboarding finished). Recorded in the audit log.
 */
export async function autoResolveEscalations(
  tx: Tx,
  actor: Actor | null,
  filter: { patientId: string; types: string[]; taskIds?: string[] },
  resolution: string,
  now = new Date(),
) {
  return asSystem(tx, async () => {
    const where = [
      eq(escalations.patientId, filter.patientId),
      inArray(escalations.type, filter.types),
      inArray(escalations.status, ["open", "acknowledged", "in_progress"]),
    ];
    if (filter.taskIds) {
      if (!filter.taskIds.length) return 0;
      where.push(inArray(escalations.taskId, filter.taskIds));
    }
    const rows = await tx.select({ id: escalations.id, type: escalations.type }).from(escalations).where(and(...where));
    for (const r of rows) {
      await tx
        .update(escalations)
        .set({ status: "resolved", resolution, resolvedBy: actor?.id ?? null, resolvedAt: now, updatedAt: now })
        .where(eq(escalations.id, r.id));
      await audit(tx, actor, { action: "escalation.auto_resolve", entityType: "escalation", entityId: r.id, summary: `Resolved automatically (${labelFor(r.type)}): ${resolution}` });
    }
    return rows.length;
  });
}
