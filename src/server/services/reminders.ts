/**
 * Reminder engine.
 *
 * For each open task we persist up to five reminder rows (24h before, 1h before,
 * at scheduled time, overdue after grace, escalation after the SLA). The rows are
 * unique on (task, kind, due-at snapshot) so generation is idempotent, and a
 * reschedule simply cancels the old rows and writes new ones for the new due time.
 * A background tick (worker process or /api/cron/tick) processes due rows; each row
 * is claimed with FOR UPDATE SKIP LOCKED and notifications are deduplicated by key,
 * so running the tick twice — or on two machines — never double-notifies.
 */
import { and, eq, inArray, lte, sql } from "drizzle-orm";
import { asSystem, withSystem, type Tx } from "../db";
import { escalationRules, journeyMilestones, notifications, patients, reminders, tasks, taskTypes, users } from "../db/schema";
import type { Settings } from "../settings";
import { getPreferences, notify } from "./notifications";
import { createEscalation, resolveOwner } from "./escalations";
import { dateStr, fmtDateTime, fmtTime, hhmm, zoned } from "@/lib/time";
import { earliestWorkingSlot, isOnWorkingDay, previousWorkingDate } from "../workdays";

type TaskLike = { id: string; scheduledAt: Date; dueAt: Date; milestoneId: string | null };

export async function escalationDelayMinutes(tx: Tx, isOnboarding: boolean, settings: Settings) {
  const code = isOnboarding ? "onboarding_task_overdue" : "followup_missed";
  const [rule] = await tx.select().from(escalationRules).where(eq(escalationRules.code, code));
  if (!rule || !rule.isActive) return { minutes: null as number | null, rule };
  const v = rule.thresholdValue;
  const minutes = rule.thresholdUnit === "hours" || rule.thresholdUnit === "working_hours" ? v * 60 : rule.thresholdUnit === "minutes" ? v : settings.reminders.escalateAfterMinutes;
  return { minutes, rule };
}

export async function scheduleTaskReminders(tx: Tx, task: TaskLike, settings: Settings, now = new Date()) {
  const r = settings.reminders;
  let isOnboarding = false;
  if (task.milestoneId) {
    const [m] = await tx.select({ o: journeyMilestones.isOnboarding }).from(journeyMilestones).where(eq(journeyMilestones.id, task.milestoneId));
    isOnboarding = m?.o ?? false;
  }
  const esc = await escalationDelayMinutes(tx, isOnboarding, settings);
  const rows: { kind: "before_24h" | "before_1h" | "at_time" | "overdue" | "escalation"; fireAt: Date }[] = [];
  const s = task.scheduledAt.getTime();
  // "When applicable": a 24h reminder only makes sense if the task is more than 24h away.
  if (r.before24h && s - 24 * 3600_000 > now.getTime()) rows.push({ kind: "before_24h", fireAt: new Date(s - 24 * 3600_000) });
  if (r.before1h && s - 3600_000 > now.getTime()) rows.push({ kind: "before_1h", fireAt: new Date(s - 3600_000) });
  if (r.atTime && s >= now.getTime() - 5 * 60_000) rows.push({ kind: "at_time", fireAt: task.scheduledAt });
  const overdueAt = new Date(task.dueAt.getTime() + r.overdueGraceMinutes * 60_000);
  rows.push({ kind: "overdue", fireAt: overdueAt < now ? now : overdueAt });
  if (esc.minutes !== null) {
    const escalateAt = new Date(task.dueAt.getTime() + esc.minutes * 60_000);
    rows.push({ kind: "escalation", fireAt: escalateAt < now ? now : escalateAt });
  }
  // Nothing fires on the clinic's days off: an early reminder moves to the previous working
  // day (same time), overdue alerts and escalations wait for the next working morning.
  const tz = settings.org.timezone;
  for (const row of rows) {
    if (isOnWorkingDay(row.fireAt, settings)) continue;
    if (OPTIONAL_KINDS.has(row.kind)) {
      const moved = zoned(previousWorkingDate(dateStr(row.fireAt, tz), settings), hhmm(row.fireAt, tz), tz);
      row.fireAt = moved > now ? moved : now;
    } else {
      row.fireAt = earliestWorkingSlot(new Date(row.fireAt.getTime() - 30 * 60_000), settings);
    }
  }
  await asSystem(tx, async () => {
    for (const row of rows) {
      await tx.insert(reminders).values({ taskId: task.id, kind: row.kind, fireAt: row.fireAt, dueAtSnapshot: task.dueAt, createdAt: now }).onConflictDoNothing();
    }
  });
  return rows.length;
}

export async function cancelTaskReminders(tx: Tx, taskId: string) {
  await asSystem(tx, async () => {
    const now = new Date();
    await tx.update(reminders).set({ status: "cancelled", processedAt: now }).where(and(eq(reminders.taskId, taskId), eq(reminders.status, "pending")));
    // Reminder and overdue alerts already sent for this task are stale once it is handled or
    // moved — mark them read so they stop showing up as outstanding work.
    await tx
      .update(notifications)
      .set({ isRead: true, readAt: now })
      .where(and(eq(notifications.taskId, taskId), eq(notifications.isRead, false), inArray(notifications.category, ["reminder", "overdue"])));
  });
}

const OPTIONAL_KINDS = new Set(["before_24h", "before_1h", "at_time"]);

/** Processes due reminders. Safe to run concurrently and repeatedly. */
export async function processDueReminders(now = new Date(), batch = 300) {
  const due = await withSystem((tx) =>
    tx.select({ id: reminders.id }).from(reminders).where(and(eq(reminders.status, "pending"), lte(reminders.fireAt, now))).orderBy(reminders.fireAt).limit(batch),
  );
  let sent = 0;
  for (const { id } of due) {
    let failure: string | null = null;
    try {
      await withSystem(async (tx) => {
        const res = await processOne(tx, id, now);
        if (res === "sent") sent++;
      });
    } catch (e) {
      failure = String((e as Error).message ?? e).slice(0, 500);
    }
    if (failure) {
      await withSystem(async (tx) => {
        const [r] = await tx.select().from(reminders).where(eq(reminders.id, id));
        if (!r || r.status !== "pending") return;
        const attempts = r.attempts + 1;
        await tx
          .update(reminders)
          .set({ attempts, lastError: failure, status: attempts >= 5 ? "failed" : "pending", fireAt: new Date(now.getTime() + 2 ** attempts * 60_000) })
          .where(eq(reminders.id, id));
      });
    }
  }
  return { due: due.length, sent };
}

async function processOne(tx: Tx, reminderId: string, now: Date): Promise<"sent" | "skipped" | "none"> {
  const locked = await tx.execute<{ id: string }>(sql`select id from reminders where id = ${reminderId} and status = 'pending' for update skip locked`);
  if (!locked.rows.length) return "none";
  const [row] = await tx
    .select({ r: reminders, t: tasks, p: patients, typeName: taskTypes.name })
    .from(reminders)
    .innerJoin(tasks, eq(tasks.id, reminders.taskId))
    .innerJoin(patients, eq(patients.id, tasks.patientId))
    .innerJoin(taskTypes, eq(taskTypes.code, tasks.taskType))
    .where(eq(reminders.id, reminderId));
  const skip = async (why: string) => {
    await tx.update(reminders).set({ status: "skipped", processedAt: now, lastError: why }).where(eq(reminders.id, reminderId));
    return "skipped" as const;
  };
  if (!row) return skip("task missing");
  const { r, t, p } = row;
  if (!["open", "in_progress"].includes(t.status)) return skip(`task ${t.status}`);
  if (r.dueAtSnapshot.getTime() !== t.dueAt.getTime()) return skip("superseded by reschedule");
  if (OPTIONAL_KINDS.has(r.kind) && now.getTime() > t.dueAt.getTime()) return skip("stale (task already past due)");
  if (p.status !== "active") return skip(`patient ${p.status}`);

  const code = p.patientCode;
  const link = `/tasks/${t.id}`;
  const assignee = t.assigneeId;

  if (OPTIONAL_KINDS.has(r.kind)) {
    if (!assignee) return skip("task unassigned");
    const prefs = await getPreferences(tx, assignee);
    if ((r.kind === "before_24h" && !prefs.remind24h) || (r.kind === "before_1h" && !prefs.remind1h) || (r.kind === "at_time" && !prefs.remindAtTime)) {
      return skip("disabled in employee preferences");
    }
    const when = r.kind === "before_24h" ? `tomorrow at ${fmtTime(t.scheduledAt)}` : r.kind === "before_1h" ? `in 1 hour (${fmtTime(t.scheduledAt)})` : "now";
    await notify(tx, {
      userId: assignee,
      category: "reminder",
      title: `${t.title} — ${p.fullName} (${code}) ${r.kind === "at_time" ? "is due now" : when}`,
      body: `${row.typeName} scheduled for ${fmtDateTime(t.scheduledAt)}. Due by ${fmtDateTime(t.dueAt)}.`,
      previewText: `${row.typeName} for ${code} ${r.kind === "at_time" ? "is scheduled now" : `is scheduled ${when}`}.`,
      link,
      taskId: t.id,
      patientId: p.id,
      priority: t.priority,
      dedupeKey: `reminder:${r.id}`,
    }, now);
  } else if (r.kind === "overdue") {
    const target = assignee ?? (await resolveOwner(tx, "team_leader", { patientId: p.id }));
    if (!target) return skip("no recipient");
    await notify(tx, {
      userId: target,
      category: "overdue",
      title: `Overdue: ${t.title} — ${p.fullName} (${code})`,
      body: `This task was due ${fmtDateTime(t.dueAt)}. Complete it with an outcome, reschedule with a reason, or escalate. Dismissing this notification does not close the task.`,
      previewText: `A ${row.typeName.toLowerCase()} for ${code} is overdue.`,
      link,
      taskId: t.id,
      patientId: p.id,
      priority: "high",
      dedupeKey: `reminder:${r.id}`,
    }, now);
  } else if (r.kind === "escalation") {
    const [m] = t.milestoneId ? await tx.select({ o: journeyMilestones.isOnboarding }).from(journeyMilestones).where(eq(journeyMilestones.id, t.milestoneId)) : [];
    const ruleCode = m?.o ? "onboarding_task_overdue" : "followup_missed";
    const [rule] = await tx.select().from(escalationRules).where(eq(escalationRules.code, ruleCode));
    if (!rule?.isActive) return skip("escalation rule inactive");
    const [assigneeUser] = assignee ? await tx.select({ name: users.fullName }).from(users).where(eq(users.id, assignee)) : [];
    await createEscalation(tx, {
      type: ruleCode === "followup_missed" ? "followup_missed" : "onboarding_overdue",
      severity: rule.severity,
      reason: `${t.title} for ${p.fullName} (${code}) is still incomplete ${rule.thresholdValue} ${rule.thresholdUnit.replace("_", " ")} after its due time (${fmtDateTime(t.dueAt)}). Assigned to ${assigneeUser?.name ?? "nobody"}.`,
      patientId: p.id,
      taskId: t.id,
      ruleCode,
      notifyRole: rule.notifyRole,
      dedupeKey: `${ruleCode}:${t.id}:${t.dueAt.toISOString()}`,
      details: { dueAt: t.dueAt, assigneeId: assignee },
    }, now);
  }
  await tx.update(reminders).set({ status: "sent", processedAt: now, attempts: r.attempts + 1 }).where(eq(reminders.id, reminderId));
  return "sent";
}

export async function remindersForTask(tx: Tx, taskId: string) {
  return asSystem(tx, () => tx.select().from(reminders).where(eq(reminders.taskId, taskId)).orderBy(reminders.fireAt));
}

export async function pendingReminderCount(tx: Tx, taskIds: string[]) {
  if (!taskIds.length) return 0;
  const [r] = await asSystem(tx, () => tx.select({ c: sql<number>`count(*)::int` }).from(reminders).where(and(inArray(reminders.taskId, taskIds), eq(reminders.status, "pending"))));
  return r?.c ?? 0;
}
