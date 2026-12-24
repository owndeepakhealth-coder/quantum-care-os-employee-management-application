/**
 * Recurring review calls: a patient can be given a review call every N days (for
 * example every 15 days), counted from a start date (usually the joining date).
 *
 *  - Only ONE review call is open per patient at a time; the next one is created once
 *    the current one is closed, on the next date of the cycle (never in the past).
 *  - Dates follow the clinic's working days (no Sundays), never come before the
 *    patient's onboarding steps, and move one working day if the patient already has
 *    another call that day.
 *  - Review calls stop automatically when the membership ends or the patient is no
 *    longer active.
 */
import { and, asc, desc, eq, inArray, isNotNull, like, sql } from "drizzle-orm";
import { z } from "zod";
import { asSystem, type Actor, type Tx } from "../db";
import { journeyMilestones, memberships, patientJourneys, patients, taskActivityLogs, tasks } from "../db/schema";
import { getSettings } from "../settings";
import { requirePermission } from "../auth/permissions";
import { invalid, notFound } from "../errors";
import { audit } from "../audit";
import { addDaysStr, dateStr, diffDaysStr, fmtDate, todayStr, zoned } from "@/lib/time";
import { earliestWorkingSlot, nextWorkingDate, onWorkingDay } from "../workdays";
import { cancelTaskReminders, scheduleTaskReminders } from "./reminders";

export const REVIEW_CALL_TYPE = "review_call";
export const REVIEW_CALL_INTERVALS = [7, 10, 14, 15, 21, 30] as const;
const REVIEW_CALL_TIME = "10:30";
const OPEN = ["open", "in_progress"] as const;
const keyPrefix = (patientId: string) => `review-call:${patientId}:`;

/** First date of the cycle (start + k × every, k ≥ 1) that is after `after` and not before `notBefore`. */
export function nextReviewDate(startDate: string, everyDays: number, after: string | null, notBefore: string): string {
  const lower = after && diffDaysStr(after, notBefore) >= 0 ? addDaysStr(after, 1) : notBefore;
  const k = Math.max(1, Math.ceil(diffDaysStr(lower, startDate) / everyDays));
  return addDaysStr(startDate, k * everyDays);
}

/**
 * Scheduler job (also run right after a cadence is set): creates the next review call
 * for every patient with a cadence and no open review call.
 */
export async function ensureReviewCalls(tx: Tx, now = new Date(), opts: { patientId?: string } = {}) {
  const settings = await getSettings(tx);
  const tz = settings.org.timezone;
  const today = todayStr(now, tz);
  const due = await tx
    .select({ id: patients.id, everyDays: patients.reviewCallEveryDays, startDate: patients.reviewCallStartDate, nutritionistId: patients.assignedNutritionistId })
    .from(patients)
    .where(
      and(
        isNotNull(patients.reviewCallEveryDays),
        isNotNull(patients.reviewCallStartDate),
        eq(patients.status, "active"),
        opts.patientId ? eq(patients.id, opts.patientId) : undefined,
        sql`not exists (select 1 from tasks t where t.patient_id = ${patients.id} and t.task_type = ${REVIEW_CALL_TYPE} and t.status in ('open','in_progress'))`,
        sql`exists (select 1 from memberships m where m.patient_id = ${patients.id} and m.status in ('active','upcoming') and m.end_date >= ${today}::date)`,
      ),
    );
  let created = 0;
  for (const p of due) {
    if (!p.everyDays || p.everyDays < 1 || !p.startDate) continue;
    const prefix = keyPrefix(p.id);
    const previous = await tx
      .select({ dedupeKey: tasks.dedupeKey, status: tasks.status })
      .from(tasks)
      .where(and(eq(tasks.patientId, p.id), like(tasks.dedupeKey, `${prefix}%`)));
    const done = previous.filter((t) => t.status !== "cancelled");
    const lastDate = done.map((t) => t.dedupeKey!.split(":").at(-1)!).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().at(-1) ?? null;
    const cycleDate = nextReviewDate(p.startDate, p.everyDays, lastDate, today);

    const [membership] = await tx
      .select({ endDate: memberships.endDate })
      .from(memberships)
      .where(and(eq(memberships.patientId, p.id), inArray(memberships.status, ["active", "upcoming"])))
      .orderBy(desc(memberships.endDate))
      .limit(1);
    if (!membership || diffDaysStr(cycleDate, membership.endDate) > 0) continue;

    // Working day, after any open onboarding step, and not on a day with another call.
    let day = nextWorkingDate(cycleDate, settings);
    const [onboarding] = await tx
      .select({ at: tasks.scheduledAt })
      .from(tasks)
      .innerJoin(journeyMilestones, eq(journeyMilestones.id, tasks.milestoneId))
      .where(and(eq(tasks.patientId, p.id), eq(journeyMilestones.isOnboarding, true), inArray(tasks.status, [...OPEN])))
      .orderBy(desc(tasks.scheduledAt))
      .limit(1);
    if (onboarding && day <= dateStr(onboarding.at, tz)) day = nextWorkingDate(addDaysStr(dateStr(onboarding.at, tz), 1), settings);
    for (let i = 0; i < 3; i++) {
      const [clash] = await tx
        .select({ id: tasks.id })
        .from(tasks)
        .where(and(eq(tasks.patientId, p.id), inArray(tasks.status, [...OPEN]), sql`(${tasks.scheduledAt} at time zone ${tz})::date = ${day}::date`))
        .limit(1);
      if (!clash) break;
      day = nextWorkingDate(addDaysStr(day, 1), settings);
    }
    let scheduledAt = zoned(day, REVIEW_CALL_TIME, tz);
    const earliest = earliestWorkingSlot(now, settings);
    if (scheduledAt < earliest) scheduledAt = earliest;
    const dueAt = onWorkingDay(new Date(scheduledAt.getTime() + 8 * 3600_000), settings);
    const [journey] = await tx
      .select({ id: patientJourneys.id })
      .from(patientJourneys)
      .where(and(eq(patientJourneys.patientId, p.id), eq(patientJourneys.status, "active")))
      .orderBy(desc(patientJourneys.cycleNumber))
      .limit(1);
    const [task] = await tx
      .insert(tasks)
      .values({
        patientId: p.id,
        journeyId: journey?.id ?? null,
        taskType: REVIEW_CALL_TYPE,
        title: `Review call (every ${p.everyDays} days)`,
        description: `Regular review call every ${p.everyDays} days, counted from ${fmtDate(p.startDate)}. This call is for the cycle date ${fmtDate(cycleDate)}.`,
        focus: ["Progress since the last call", "Adherence to the agreed plan", "Challenges and barriers", "Questions or concerns from the patient"],
        source: "system",
        assigneeId: p.nutritionistId,
        assigneeRole: "nutritionist",
        priority: "normal",
        scheduledAt,
        dueAt,
        originalDueAt: dueAt,
        onTimeBasisDueAt: dueAt,
        // Sequence number keeps keys unique after a cycle is changed back and forth; two
        // schedulers racing for the same call still collide and only one task is created.
        dedupeKey: `${prefix}${previous.length + 1}:${p.startDate}:${p.everyDays}:${cycleDate}`,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning();
    if (!task) continue;
    created++;
    await tx.insert(taskActivityLogs).values({ taskId: task.id, actorId: null, action: "created", toStatus: "open", details: { source: "review_call", everyDays: p.everyDays, cycleDate, number: done.length + 1 }, createdAt: now });
    await scheduleTaskReminders(tx, task, settings, now);
  }
  return created;
}

async function cancelOpenReviewCalls(tx: Tx, actor: Actor, patientId: string, reason: string, now: Date) {
  const open = await tx
    .select({ id: tasks.id, status: tasks.status })
    .from(tasks)
    .where(and(eq(tasks.patientId, patientId), eq(tasks.taskType, REVIEW_CALL_TYPE), inArray(tasks.status, [...OPEN])));
  for (const t of open) {
    await tx.update(tasks).set({ status: "cancelled", pointsEligible: false, updatedAt: now }).where(eq(tasks.id, t.id));
    await cancelTaskReminders(tx, t.id);
    await tx.insert(taskActivityLogs).values({ taskId: t.id, actorId: actor.id, action: "cancelled", fromStatus: t.status, toStatus: "cancelled", details: { reason }, createdAt: now });
  }
  return open.length;
}

async function joiningDate(tx: Tx, patientId: string) {
  const [m] = await tx.select({ d: memberships.enrollmentDate }).from(memberships).where(eq(memberships.patientId, patientId)).orderBy(asc(memberships.enrollmentDate)).limit(1);
  return m?.d ?? null;
}

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
export const reviewScheduleSchema = z.object({
  everyDays: z.coerce.number().int().min(3, "At least every 3 days").max(90, "At most every 90 days").nullable(),
  startDate: dateSchema.optional().nullable(),
});

/** Sets, changes or stops a patient's review-call cadence. */
export async function setReviewCallSchedule(tx: Tx, actor: Actor, patientId: string, raw: z.input<typeof reviewScheduleSchema>, now = new Date()) {
  await requirePermission(tx, actor, "journeys.manage");
  const input = reviewScheduleSchema.parse(raw);
  const [p] = await tx.select().from(patients).where(eq(patients.id, patientId));
  if (!p) throw notFound("Patient not found.");
  if (input.everyDays && p.status !== "active") throw invalid("Review calls can only be scheduled for active patients.");
  const startDate = input.everyDays ? (input.startDate || p.reviewCallStartDate || (await joiningDate(tx, patientId)) || todayStr(now)) : null;
  const before = { everyDays: p.reviewCallEveryDays, startDate: p.reviewCallStartDate };
  if (before.everyDays === input.everyDays && before.startDate === startDate) return { changed: false, next: await nextOpenReviewCall(tx, patientId) };
  await asSystem(tx, async () => {
    await cancelOpenReviewCalls(tx, actor, patientId, input.everyDays ? `Review call cycle changed by ${actor.name}` : `Review calls stopped by ${actor.name}`, now);
    await tx.update(patients).set({ reviewCallEveryDays: input.everyDays, reviewCallStartDate: startDate, updatedAt: now }).where(eq(patients.id, patientId));
    if (input.everyDays) await ensureReviewCalls(tx, now, { patientId });
  });
  await audit(tx, actor, {
    action: "patient.review_calls",
    entityType: "patient",
    entityId: patientId,
    summary: input.everyDays ? `Review call every ${input.everyDays} days from ${startDate} for ${p.patientCode}` : `Stopped review calls for ${p.patientCode}`,
    before,
    after: { everyDays: input.everyDays, startDate },
  });
  return { changed: true, next: await nextOpenReviewCall(tx, patientId) };
}

export const bulkReviewSchema = z
  .object({
    joinedFrom: dateSchema,
    joinedTo: dateSchema,
    everyDays: z.coerce.number().int().min(3, "At least every 3 days").max(90, "At most every 90 days"),
    overwrite: z.boolean().default(false),
  })
  .refine((v) => v.joinedFrom <= v.joinedTo, { message: "The first date must be on or before the last date", path: ["joinedTo"] });

/**
 * Gives every active patient (visible to the actor) who joined between two dates a review
 * call every N days, counted from their own joining date.
 */
export async function bulkSetReviewCalls(tx: Tx, actor: Actor, raw: z.input<typeof bulkReviewSchema>, now = new Date()) {
  await requirePermission(tx, actor, "journeys.manage");
  const input = bulkReviewSchema.parse(raw);
  const rows = await tx.execute<{ id: string; joined: string; every: number | null; start: string | null }>(sql`
    select p.id, j.joined::text as joined, p.review_call_every_days as every, p.review_call_start_date::text as start
    from patients p
    join (select distinct on (patient_id) patient_id, enrollment_date as joined from memberships order by patient_id, enrollment_date asc) j on j.patient_id = p.id
    where p.status = 'active' and j.joined between ${input.joinedFrom}::date and ${input.joinedTo}::date`);
  let updated = 0, skipped = 0, created = 0;
  for (const r of rows.rows) {
    if (r.every && !input.overwrite) { skipped++; continue; }
    if (r.every === input.everyDays && r.start === r.joined) { skipped++; continue; }
    await asSystem(tx, async () => {
      await cancelOpenReviewCalls(tx, actor, r.id, `Review call cycle changed by ${actor.name}`, now);
      await tx.update(patients).set({ reviewCallEveryDays: input.everyDays, reviewCallStartDate: r.joined, updatedAt: now }).where(eq(patients.id, r.id));
      created += await ensureReviewCalls(tx, now, { patientId: r.id });
    });
    updated++;
  }
  await audit(tx, actor, {
    action: "patient.review_calls_bulk",
    entityType: "patient",
    summary: `Review call every ${input.everyDays} days for ${updated} patient(s) who joined ${input.joinedFrom} – ${input.joinedTo}${skipped ? ` (${skipped} already had a review cycle and were left as they were)` : ""}`,
    after: { ...input, updated, skipped, created },
  });
  return { matched: rows.rows.length, updated, skipped, created };
}

export async function nextOpenReviewCall(tx: Tx, patientId: string) {
  const [t] = await tx
    .select({ id: tasks.id, title: tasks.title, scheduledAt: tasks.scheduledAt, status: tasks.status })
    .from(tasks)
    .where(and(eq(tasks.patientId, patientId), eq(tasks.taskType, REVIEW_CALL_TYPE), inArray(tasks.status, [...OPEN])))
    .orderBy(asc(tasks.scheduledAt))
    .limit(1);
  return t ?? null;
}

/** Shown on the patient page. */
export async function reviewCallStatus(tx: Tx, patientId: string) {
  const [p] = await tx.select({ everyDays: patients.reviewCallEveryDays, startDate: patients.reviewCallStartDate }).from(patients).where(eq(patients.id, patientId));
  if (!p) return null;
  const [last] = await tx
    .select({ completedAt: tasks.completedAt })
    .from(tasks)
    .where(and(eq(tasks.patientId, patientId), eq(tasks.taskType, REVIEW_CALL_TYPE), eq(tasks.status, "completed")))
    .orderBy(desc(tasks.completedAt))
    .limit(1);
  return { everyDays: p.everyDays, startDate: p.startDate, joinedOn: await joiningDate(tx, patientId), next: await nextOpenReviewCall(tx, patientId), lastCompletedAt: last?.completedAt ?? null };
}
