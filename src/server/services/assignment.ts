import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { asSystem, type Actor, type Tx } from "../db";
import { comments, employees, patientAssignments, patients, taskActivityLogs, tasks, teams, users } from "../db/schema";
import { can } from "../auth/permissions";
import { forbidden, invalid, notFound } from "../errors";
import { notify } from "./notifications";
import { audit } from "../audit";
import { todayStr } from "@/lib/time";

export type WorkloadRow = {
  id: string;
  name: string;
  teamId: string | null;
  teamName: string | null;
  maxPatients: number;
  activePatients: number;
  openTasks: number;
  overdueTasks: number;
  onLeave: boolean;
  acceptsNewPatients: boolean;
  utilisation: number;
};

/** Current workload of every active nutritionist (used for allocation & dashboards). */
export async function nutritionistWorkloads(tx: Tx, now = new Date(), teamId?: string | null): Promise<WorkloadRow[]> {
  const today = todayStr(now);
  const rows = await tx.execute<{
    id: string; name: string; team_id: string | null; team_name: string | null; max_patients: number; accepts: boolean;
    active_patients: number; open_tasks: number; overdue_tasks: number; on_leave: boolean;
  }>(sql`
    select u.id, u.full_name as name, e.team_id, t.name as team_name, e.max_patients, e.accepts_new_patients as accepts,
      (select count(*) from patients p where p.assigned_nutritionist_id = u.id and p.status = 'active')::int as active_patients,
      (select count(*) from tasks tk where tk.assignee_id = u.id and tk.status in ('open','in_progress'))::int as open_tasks,
      (select count(*) from tasks tk where tk.assignee_id = u.id and tk.status in ('open','in_progress') and tk.due_at < ${now})::int as overdue_tasks,
      exists (select 1 from employee_leaves l where l.employee_id = u.id and l.status = 'approved' and ${today}::date between l.start_date and l.end_date) as on_leave
    from users u
    join employees e on e.user_id = u.id
    left join teams t on t.id = e.team_id
    where u.role = 'nutritionist' and u.is_active ${teamId ? sql`and e.team_id = ${teamId}` : sql``}
    order by u.full_name`);
  return rows.rows.map((r) => ({
    id: r.id, name: r.name, teamId: r.team_id, teamName: r.team_name, maxPatients: r.max_patients, activePatients: r.active_patients,
    openTasks: r.open_tasks, overdueTasks: r.overdue_tasks, onLeave: r.on_leave, acceptsNewPatients: r.accepts,
    utilisation: r.max_patients ? r.active_patients / r.max_patients : 1,
  }));
}

/**
 * Workload-based allocation: among nutritionists who are active, accepting new
 * patients, not on approved leave today and below capacity, choose the lowest
 * utilisation (ties broken by fewest open tasks, then fewest overdue).
 */
export async function pickNutritionist(tx: Tx, now = new Date(), teamId?: string | null) {
  const candidates = (await nutritionistWorkloads(tx, now, teamId)).filter((w) => w.acceptsNewPatients && !w.onLeave && w.activePatients < w.maxPatients);
  candidates.sort((a, b) => a.utilisation - b.utilisation || a.openTasks - b.openTasks || a.overdueTasks - b.overdueTasks);
  const chosen = candidates[0] ?? null;
  return chosen ? { id: chosen.id, reason: `Workload allocation: ${chosen.activePatients}/${chosen.maxPatients} active patients, ${chosen.openTasks} open tasks` } : null;
}

async function teamOf(tx: Tx, userId: string) {
  const [e] = await tx.select({ teamId: employees.teamId, leaderId: teams.leaderId }).from(employees).leftJoin(teams, eq(teams.id, employees.teamId)).where(eq(employees.userId, userId));
  return e ?? { teamId: null, leaderId: null };
}

export async function ledTeamIds(tx: Tx, leaderId: string) {
  return (await tx.select({ id: teams.id }).from(teams).where(eq(teams.leaderId, leaderId))).map((t) => t.id);
}

/**
 * Assigns or reassigns a patient's nutritionist. Open nutritionist tasks move to the
 * new owner; every change is logged and both employees are notified.
 */
export async function assignPatient(
  tx: Tx,
  actor: Actor | null,
  input: { patientId: string; nutritionistId: string | "auto"; reason?: string; handoverNote?: string; method?: string },
  now = new Date(),
) {
  const [patient] = await tx.select().from(patients).where(eq(patients.id, input.patientId)).for("update");
  if (!patient) throw notFound();
  if (patient.status === "erased") throw invalid("Patient record has been anonymised.");
  const isReassign = Boolean(patient.assignedNutritionistId);

  let nutritionistId = input.nutritionistId;
  let reason = input.reason ?? null;
  let method = input.method ?? (isReassign ? "reassignment" : "manual");
  if (nutritionistId === "auto") {
    const pick = await pickNutritionist(tx, now);
    if (!pick) throw invalid("No nutritionist currently has capacity. The patient remains unassigned and the operations lead will be alerted.");
    nutritionistId = pick.id;
    reason = reason ?? pick.reason;
    method = "workload";
  }
  const [target] = await tx.select({ u: users, e: employees }).from(users).innerJoin(employees, eq(employees.userId, users.id)).where(eq(users.id, nutritionistId));
  if (!target || !target.u.isActive || !["nutritionist", "team_leader"].includes(target.u.role)) throw invalid("Choose an active nutritionist.");
  if (patient.assignedNutritionistId === nutritionistId) return { nutritionistId, changed: false };

  if (actor) {
    const any = await can(tx, actor, "patients.reassign_any");
    if (!any) {
      if (!isReassign && (await can(tx, actor, "patients.assign_initial"))) {
        // ok: initial assignment by operations
      } else if (await can(tx, actor, "patients.reassign_team")) {
        const led = await ledTeamIds(tx, actor.id);
        const fromTeam = patient.assignedNutritionistId ? (await teamOf(tx, patient.assignedNutritionistId)).teamId : patient.teamId;
        if (!target.e.teamId || !led.includes(target.e.teamId) || (fromTeam && !led.includes(fromTeam))) {
          throw forbidden("Team leaders can only reassign patients between nutritionists in their own team.");
        }
      } else {
        throw forbidden("Your role cannot assign this patient.");
      }
    }
  }
  if (isReassign && (!reason || reason.trim().length < 5) && method === "reassignment") throw invalid("Give a reason for the reassignment.");

  const previous = patient.assignedNutritionistId;
  await tx.update(patientAssignments).set({ endedAt: now }).where(and(eq(patientAssignments.patientId, patient.id), isNull(patientAssignments.endedAt)));
  await tx.insert(patientAssignments).values({ patientId: patient.id, nutritionistId, teamId: target.e.teamId, assignedBy: actor?.id ?? null, method, reason, startedAt: now });
  await tx.update(patients).set({ assignedNutritionistId: nutritionistId, teamId: target.e.teamId, assignedAt: now, assignmentSlaDueAt: null, updatedAt: now }).where(eq(patients.id, patient.id));

  if (!isReassign) {
    const { autoResolveEscalations } = await import("./escalations");
    await autoResolveEscalations(tx, actor, { patientId: patient.id, types: ["unassigned_patient"] }, `Patient assigned to ${target.u.fullName}.`, now);
  }

  // Move open nutritionist-role tasks (and unassigned ones) to the new owner.
  const moved = await tx
    .update(tasks)
    .set({ assigneeId: nutritionistId, updatedAt: now })
    .where(and(eq(tasks.patientId, patient.id), inArray(tasks.status, ["open", "in_progress"]), eq(tasks.assigneeRole, "nutritionist")))
    .returning({ id: tasks.id });
  for (const t of moved) {
    await tx.insert(taskActivityLogs).values({ taskId: t.id, actorId: actor?.id ?? null, action: "reassigned", details: { from: previous, to: nutritionistId, reason }, createdAt: now });
  }
  if (input.handoverNote && input.handoverNote.trim()) {
    await tx.insert(comments).values({ entityType: "patient", entityId: patient.id, patientId: patient.id, authorId: actor?.id ?? nutritionistId, kind: "handover", body: input.handoverNote.trim(), createdAt: now });
  }
  await notify(tx, {
    userId: nutritionistId,
    category: "assignment",
    title: `${isReassign ? "Patient reassigned to you" : "New patient assigned"}: ${patient.fullName} (${patient.patientCode})`,
    body: `${moved.length} open task(s) are now in your queue.${input.handoverNote ? " A handover note is attached." : ""}`,
    previewText: `A patient (${patient.patientCode}) has been assigned to you.`,
    link: `/patients/${patient.id}`,
    patientId: patient.id,
    priority: "high",
    dedupeKey: `assign:${patient.id}:${nutritionistId}:${now.getTime()}`,
  }, now);
  if (previous) {
    await notify(tx, {
      userId: previous,
      category: "assignment",
      title: `Patient reassigned: ${patient.patientCode}`,
      body: `This patient is now managed by ${target.u.fullName}.`,
      previewText: `A patient (${patient.patientCode}) was reassigned.`,
      link: null,
      dedupeKey: `unassign:${patient.id}:${previous}:${now.getTime()}`,
    }, now);
  }
  await asSystem(tx, () =>
    audit(tx, actor, {
      action: isReassign ? "patient.reassign" : "patient.assign",
      entityType: "patient",
      entityId: patient.id,
      summary: `${isReassign ? "Reassigned" : "Assigned"} ${patient.patientCode} to ${target.u.fullName} (${method})`,
      before: { nutritionistId: previous },
      after: { nutritionistId, reason, tasksMoved: moved.length },
    }),
  );
  return { nutritionistId, changed: true, tasksMoved: moved.length };
}
