import { and, eq, gte, inArray, or, sql } from "drizzle-orm";
import type { Tx } from "../db";
import { consultations, taskActivityLogs, tasks } from "../db/schema";
import { getSettings } from "../settings";
import { DAY_NAMES, onWorkingDay, workingDays } from "../workdays";
import { inTz } from "@/lib/time";
import { cancelTaskReminders, scheduleTaskReminders } from "./reminders";

/**
 * Scheduler job: open tasks that sit on a day the clinic is closed (Sunday by default)
 * move to the next working day at the same time. This tidies up tasks created before
 * the rule existed, or after an admin changes the working days in Settings. Only
 * upcoming work moves — overdue history is left as it is. The move is not counted as
 * an employee reschedule.
 */
export async function moveTasksOffNonWorkingDays(tx: Tx, now = new Date(), batch = 500) {
  const settings = await getSettings(tx);
  const tz = settings.org.timezone;
  const working = workingDays(settings);
  const off = [0, 1, 2, 3, 4, 5, 6].filter((d) => !working.includes(d));
  if (!off.length) return 0;
  const offList = sql.join(off.map((d) => sql`${d}`), sql`, `);
  const onOffDay = (col: typeof tasks.scheduledAt | typeof tasks.dueAt) => sql`extract(dow from ${col} at time zone ${tz})::int in (${offList})`;
  const rows = await tx
    .select()
    .from(tasks)
    .where(
      and(
        inArray(tasks.status, ["open", "in_progress"]),
        or(and(gte(tasks.scheduledAt, now), onOffDay(tasks.scheduledAt)), and(gte(tasks.dueAt, now), onOffDay(tasks.dueAt))),
      ),
    )
    .limit(batch);
  let moved = 0;
  for (const t of rows) {
    const scheduledAt = t.scheduledAt >= now ? onWorkingDay(t.scheduledAt, settings) : t.scheduledAt;
    const shift = scheduledAt.getTime() - t.scheduledAt.getTime();
    const dueAt = onWorkingDay(new Date(t.dueAt.getTime() + shift), settings);
    if (scheduledAt.getTime() === t.scheduledAt.getTime() && dueAt.getTime() === t.dueAt.getTime()) continue;
    const sameTime = (d: Date) => d.getTime() === t.dueAt.getTime();
    await tx
      .update(tasks)
      .set({
        scheduledAt,
        dueAt,
        originalDueAt: sameTime(t.originalDueAt) ? dueAt : t.originalDueAt,
        onTimeBasisDueAt: sameTime(t.onTimeBasisDueAt) ? dueAt : t.onTimeBasisDueAt,
        updatedAt: now,
      })
      .where(eq(tasks.id, t.id));
    await cancelTaskReminders(tx, t.id);
    await scheduleTaskReminders(tx, { id: t.id, scheduledAt, dueAt, milestoneId: t.milestoneId }, settings, now);
    if (shift) await tx.update(consultations).set({ scheduledAt }).where(and(eq(consultations.taskId, t.id), eq(consultations.status, "scheduled")));
    const day = DAY_NAMES[inTz(shift ? t.scheduledAt : t.dueAt, tz).getDay()];
    await tx.insert(taskActivityLogs).values({
      taskId: t.id,
      actorId: null,
      action: "rescheduled",
      fromStatus: t.status,
      toStatus: t.status,
      details: { from: t.scheduledAt, to: scheduledAt, reason: "non_working_day", note: shift ? `Moved automatically: the clinic does not work on ${day}s.` : `Deadline moved off ${day}, a non-working day.`, movesOnTimeBasis: true },
      createdAt: now,
    });
    moved++;
  }
  return moved;
}
