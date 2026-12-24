import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Actor, Role, Tx } from "../db";
import { asSystem } from "../db";
import { employeeLeaves, employees, sessions, tasks, teams, users } from "../db/schema";
import { requirePermission } from "../auth/permissions";
import { forbidden, invalid, notFound } from "../errors";
import { hashPassword, randomToken } from "../crypto";
import { validatePasswordStrength } from "../auth/core";
import { audit } from "../audit";
import { notify } from "./notifications";
import { ledTeamIds } from "./assignment";
import { zoned } from "@/lib/time";

export async function listEmployees(tx: Tx) {
  return tx
    .select({ u: { id: users.id, fullName: users.fullName, email: users.email, handle: users.handle, role: users.role, isActive: users.isActive, lastLoginAt: users.lastLoginAt, lockedUntil: users.lockedUntil, isLocked: sql<boolean>`coalesce(${users.lockedUntil} > now(), false)` }, e: employees, teamName: teams.name })
    .from(users)
    .leftJoin(employees, eq(employees.userId, users.id))
    .leftJoin(teams, eq(teams.id, employees.teamId))
    .orderBy(users.role, users.fullName);
}

export async function listTeams(tx: Tx) {
  return tx
    .select({ t: teams, leaderName: users.fullName, members: sql<number>`(select count(*)::int from employees e join users u2 on u2.id = e.user_id where e.team_id = ${teams.id} and u2.is_active)` })
    .from(teams)
    .leftJoin(users, eq(users.id, teams.leaderId))
    .orderBy(teams.name);
}

export const employeeSchema = z.object({
  fullName: z.string().trim().min(3).max(120),
  email: z.string().trim().email(),
  role: z.enum(["super_admin", "team_leader", "nutritionist", "operations"]),
  employeeCode: z.string().trim().min(2).max(20),
  designation: z.string().trim().max(80).optional(),
  phone: z.string().trim().max(20).optional(),
  teamId: z.string().uuid().optional().nullable(),
  maxPatients: z.coerce.number().int().min(0).max(500).default(40),
  isClinician: z.boolean().default(false),
  isOperationsLead: z.boolean().default(false),
  temporaryPassword: z.string().min(10),
});

export async function createEmployee(tx: Tx, actor: Actor, raw: z.input<typeof employeeSchema>, now = new Date()) {
  await requirePermission(tx, actor, "team.manage");
  const input = employeeSchema.parse(raw);
  validatePasswordStrength(input.temporaryPassword);
  const handleBase = input.fullName.toLowerCase().replace(/^dr\.?\s+/, "").replace(/[^a-z]+/g, ".").replace(/^\.|\.$/g, "").slice(0, 30) || "user";
  let handle = handleBase;
  for (let i = 2; (await tx.select({ id: users.id }).from(users).where(eq(users.handle, handle))).length; i++) handle = `${handleBase}${i}`;
  const [u] = await tx
    .insert(users)
    .values({ email: input.email.toLowerCase(), passwordHash: await hashPassword(input.temporaryPassword), fullName: input.fullName, handle, role: input.role, mustChangePassword: true, calendarToken: randomToken(24), createdAt: now, updatedAt: now })
    .returning();
  await tx.insert(employees).values({ userId: u.id, employeeCode: input.employeeCode, designation: input.designation ?? null, phone: input.phone ?? null, teamId: input.teamId ?? null, maxPatients: input.maxPatients, isClinician: input.isClinician, isOperationsLead: input.isOperationsLead, joinedOn: now.toISOString().slice(0, 10), createdAt: now });
  await audit(tx, actor, { action: "employee.create", entityType: "user", entityId: u.id, summary: `Created ${input.role} account for ${input.fullName}` });
  return u;
}

export const employeeUpdateSchema = z.object({
  userId: z.string().uuid(),
  role: z.enum(["super_admin", "team_leader", "nutritionist", "operations"]),
  teamId: z.string().uuid().optional().nullable(),
  designation: z.string().trim().max(80).optional(),
  maxPatients: z.coerce.number().int().min(0).max(500),
  isClinician: z.boolean(),
  isOperationsLead: z.boolean(),
  acceptsNewPatients: z.boolean(),
  isActive: z.boolean(),
  workingDays: z.array(z.coerce.number().int().min(0).max(6)).optional(),
  workStart: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  workEnd: z.string().regex(/^\d{2}:\d{2}$/).optional(),
});

export async function updateEmployee(tx: Tx, actor: Actor, raw: z.input<typeof employeeUpdateSchema>, now = new Date()) {
  await requirePermission(tx, actor, "team.manage");
  const input = employeeUpdateSchema.parse(raw);
  if (input.userId === actor.id && (!input.isActive || input.role !== actor.role)) throw invalid("You cannot deactivate yourself or change your own role.");
  const [before] = await tx.select({ u: users, e: employees }).from(users).leftJoin(employees, eq(employees.userId, users.id)).where(eq(users.id, input.userId));
  if (!before) throw notFound();
  await tx.update(users).set({ role: input.role as Role, isActive: input.isActive, updatedAt: now }).where(eq(users.id, input.userId));
  await tx
    .update(employees)
    .set({
      teamId: input.teamId ?? null, designation: input.designation ?? null, maxPatients: input.maxPatients, isClinician: input.isClinician, isOperationsLead: input.isOperationsLead, acceptsNewPatients: input.acceptsNewPatients,
      workingHours: input.workingDays && input.workStart && input.workEnd ? { days: input.workingDays, start: input.workStart, end: input.workEnd } : null,
    })
    .where(eq(employees.userId, input.userId));
  if (!input.isActive) await tx.update(sessions).set({ revokedAt: now }).where(eq(sessions.userId, input.userId));
  await audit(tx, actor, { action: "employee.update", entityType: "user", entityId: input.userId, summary: `Updated employee ${before.u.fullName}`, before: { role: before.u.role, active: before.u.isActive, teamId: before.e?.teamId }, after: input });
}

export async function resetEmployeePassword(tx: Tx, actor: Actor, userId: string, temporaryPassword: string, now = new Date()) {
  await requirePermission(tx, actor, "team.manage");
  validatePasswordStrength(temporaryPassword);
  await tx.update(users).set({ passwordHash: await hashPassword(temporaryPassword), mustChangePassword: true, failedLoginCount: 0, lockedUntil: null, updatedAt: now }).where(eq(users.id, userId));
  await tx.update(sessions).set({ revokedAt: now }).where(eq(sessions.userId, userId));
  await audit(tx, actor, { action: "employee.password_reset", entityType: "user", entityId: userId, summary: "Reset password (temporary password issued)" });
}

/** Clears a sign-in lockout (after repeated wrong passwords) without changing the password. */
export async function unlockEmployee(tx: Tx, actor: Actor, userId: string, now = new Date()) {
  await requirePermission(tx, actor, "team.manage");
  const [u] = await tx.select({ name: users.fullName, lockedUntil: users.lockedUntil, failed: users.failedLoginCount }).from(users).where(eq(users.id, userId));
  if (!u) throw notFound();
  await tx.update(users).set({ failedLoginCount: 0, lockedUntil: null, updatedAt: now }).where(eq(users.id, userId));
  await audit(tx, actor, { action: "employee.unlock", entityType: "user", entityId: userId, summary: `Unlocked sign-in for ${u.name}`, before: { lockedUntil: u.lockedUntil, failedLoginCount: u.failed }, after: { lockedUntil: null, failedLoginCount: 0 } });
}

export async function saveTeam(tx: Tx, actor: Actor, input: { id?: string; name: string; description?: string; leaderId?: string | null }, now = new Date()) {
  await requirePermission(tx, actor, "team.manage");
  if (input.name.trim().length < 2) throw invalid("Team name is required.");
  if (input.leaderId) {
    const [l] = await tx.select({ role: users.role }).from(users).where(eq(users.id, input.leaderId));
    if (!l || !["team_leader", "super_admin"].includes(l.role)) throw invalid("Team leader must have the Team Leader role.");
  }
  if (input.id) await tx.update(teams).set({ name: input.name.trim(), description: input.description ?? null, leaderId: input.leaderId ?? null }).where(eq(teams.id, input.id));
  else await tx.insert(teams).values({ name: input.name.trim(), description: input.description ?? null, leaderId: input.leaderId ?? null, createdAt: now });
  await audit(tx, actor, { action: input.id ? "team.update" : "team.create", entityType: "team", entityId: input.id ?? input.name, summary: `${input.id ? "Updated" : "Created"} team ${input.name}` });
}

// ── Leave ──
export const leaveSchema = z.object({
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  leaveType: z.enum(["casual", "sick", "earned", "other"]),
  reason: z.string().trim().max(500).optional(),
  employeeId: z.string().uuid().optional(),
});

export async function requestLeave(tx: Tx, actor: Actor, raw: z.input<typeof leaveSchema>, now = new Date()) {
  const input = leaveSchema.parse(raw);
  if (input.endDate < input.startDate) throw invalid("End date must be on or after start date.");
  const forOther = input.employeeId && input.employeeId !== actor.id;
  if (forOther) await requirePermission(tx, actor, "team.approve_leave");
  const employeeId = input.employeeId ?? actor.id;
  const autoApprove = Boolean(forOther);
  const [l] = await tx.insert(employeeLeaves).values({ employeeId, startDate: input.startDate, endDate: input.endDate, leaveType: input.leaveType, reason: input.reason ?? null, status: autoApprove ? "approved" : "requested", decidedBy: autoApprove ? actor.id : null, decidedAt: autoApprove ? now : null, createdAt: now }).returning();
  if (!autoApprove) {
    const [e] = await tx.select({ leaderId: teams.leaderId }).from(employees).leftJoin(teams, eq(teams.id, employees.teamId)).where(eq(employees.userId, actor.id));
    const approvers = e?.leaderId ? [e.leaderId] : (await tx.select({ id: users.id }).from(users).where(eq(users.role, "super_admin"))).map((r) => r.id);
    for (const a of approvers) await notify(tx, { userId: a, category: "system", title: `Leave request from ${actor.name}`, body: `${input.startDate} → ${input.endDate} (${input.leaveType})`, previewText: "A leave request needs approval.", link: "/team?tab=leave", dedupeKey: `leave:${l.id}:${a}` }, now);
  }
  await audit(tx, actor, { action: "leave.request", entityType: "leave", entityId: l.id, summary: `Leave ${input.startDate}→${input.endDate} ${autoApprove ? "recorded (approved)" : "requested"}` });
  return l;
}

export async function decideLeave(tx: Tx, actor: Actor, leaveId: string, decision: "approved" | "rejected", now = new Date()) {
  await requirePermission(tx, actor, "team.approve_leave");
  const [l] = await tx.select().from(employeeLeaves).where(eq(employeeLeaves.id, leaveId)).for("update");
  if (!l) throw notFound();
  if (l.employeeId === actor.id) throw forbidden("You cannot approve your own leave.");
  if (actor.role === "team_leader") {
    const led = await ledTeamIds(tx, actor.id);
    const [e] = await tx.select({ teamId: employees.teamId }).from(employees).where(eq(employees.userId, l.employeeId));
    if (!e?.teamId || !led.includes(e.teamId)) throw forbidden("You can only decide leave for your own team.");
  }
  if (l.status !== "requested") throw invalid("Leave already decided.");
  await tx.update(employeeLeaves).set({ status: decision, decidedBy: actor.id, decidedAt: now }).where(eq(employeeLeaves.id, leaveId));
  await notify(tx, { userId: l.employeeId, category: "system", title: `Leave ${decision}`, body: `${l.startDate} → ${l.endDate}`, previewText: `Your leave request was ${decision}.`, link: "/team?tab=leave", dedupeKey: `leave-decision:${leaveId}` }, now);
  await audit(tx, actor, { action: `leave.${decision}`, entityType: "leave", entityId: leaveId, summary: `Leave ${decision}` });
}

export async function listLeaves(tx: Tx, actor: Actor) {
  const rows = await tx
    .select({ l: employeeLeaves, name: users.fullName, teamId: employees.teamId })
    .from(employeeLeaves)
    .innerJoin(users, eq(users.id, employeeLeaves.employeeId))
    .leftJoin(employees, eq(employees.userId, users.id))
    .orderBy(desc(employeeLeaves.startDate))
    .limit(200);
  if (actor.role === "super_admin") return rows;
  const led = actor.role === "team_leader" ? await ledTeamIds(tx, actor.id) : [];
  return rows.filter((r) => r.l.employeeId === actor.id || (r.teamId && led.includes(r.teamId)));
}

/** Open tasks that fall inside approved leave — surfaced to team leaders for reassignment. */
export async function tasksDuringLeave(tx: Tx, actor: Actor) {
  const led = actor.role === "team_leader" ? await ledTeamIds(tx, actor.id) : null;
  const res = await asSystem(tx, () =>
    tx.execute<{ task_id: string; title: string; due_at: Date; employee: string; employee_id: string; patient_code: string }>(sql`
      select t.id as task_id, t.title, t.due_at, u.full_name as employee, u.id as employee_id, p.patient_code
      from tasks t join users u on u.id = t.assignee_id join employees e on e.user_id = u.id join patients p on p.id = t.patient_id
      join employee_leaves l on l.employee_id = t.assignee_id and l.status = 'approved'
        and (t.scheduled_at at time zone 'Asia/Kolkata')::date between l.start_date and l.end_date
      where t.status in ('open','in_progress') ${led ? (led.length ? sql`and e.team_id in (${sql.join(led.map((id) => sql`${id}::uuid`), sql`, `)})` : sql`and false`) : sql``}
      order by t.due_at limit 100`),
  );
  void inArray; void and; void tasks; void zoned;
  return res.rows;
}
