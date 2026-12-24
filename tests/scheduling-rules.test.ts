import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray, like } from "drizzle-orm";
import { setupWorld, T0, at, hours, taskByKey, goodOutcome, type World } from "./helpers";
import { withActor, withSystem, type Actor } from "@/server/db";
import { journeyMilestones, notifications, patients, reminders, taskActivityLogs, tasks } from "@/server/db/schema";
import { AUTO_SKIP_REASON, restoreSkippedOnboarding } from "@/server/services/journeys";
import { completeTask, createAdhocTask, rescheduleTask, type OutcomeInput } from "@/server/services/tasks";
import { moveTasksOffNonWorkingDays } from "@/server/services/workday-moves";
import { bulkSetReviewCalls, ensureReviewCalls, nextReviewDate, setReviewCallSchedule } from "@/server/services/review-calls";
import { dateStr, inTz } from "@/lib/time";

/**
 * Regression tests for the December 2026 clinic requests:
 *  1. "There was no onboarding call — the Day-3 follow-up was assigned directly"
 *  2. "Give people who joined in October a review call every 15 days"
 *  3. "Don't assign tasks on Sundays"
 */
let w: World;
beforeAll(async () => { w = await setupWorld(); });

const isSunday = (d: Date) => inTz(d).getDay() === 0;
const journeyTasks = (patientId: string) =>
  withSystem((tx) =>
    tx.select({ t: tasks, m: journeyMilestones }).from(tasks).innerJoin(journeyMilestones, eq(journeyMilestones.id, tasks.milestoneId)).where(eq(tasks.patientId, patientId)),
  );
const finish = (actor: Actor, taskId: string, input: OutcomeInput, now: Date) => withActor(actor, (tx) => completeTask(tx, actor, taskId, input, now));

describe("the onboarding call always comes first", () => {
  it("registering a patient days after the start date still creates the onboarding call, today", async () => {
    // Joined Wednesday 28 Oct, registered Monday 2 Nov (5 days late) — the "Sathish S" case.
    const { patient } = await w.newPatient(w.actors.ops, { enrollmentDate: "2026-10-28", startDate: "2026-10-28" });
    const welcome = await taskByKey(patient.id, "welcome_contact");
    const admin = await taskByKey(patient.id, "admin_onboarding");
    const consult = await taskByKey(patient.id, "initial_consultation");
    expect(admin && welcome && consult).toBeTruthy();
    expect(dateStr(admin.scheduledAt)).toBe("2026-11-02");
    expect(dateStr(welcome.scheduledAt)).toBe("2026-11-02");
    expect(dateStr(consult.scheduledAt)).toBe("2026-11-03");
    const rows = await journeyTasks(patient.id);
    expect(rows.filter((r) => r.m.isOnboarding)).toHaveLength(3);
    expect(rows.filter((r) => r.m.isOnboarding).every((r) => r.m.status === "pending")).toBe(true);
    // Nothing else is scheduled before the onboarding steps are finished.
    for (const r of rows.filter((x) => !x.m.isOnboarding)) expect(dateStr(r.t.scheduledAt) > dateStr(consult.scheduledAt)).toBe(true);
    // The onboarding-week activities follow in order (none were silently skipped).
    const nutrition = await taskByKey(patient.id, "nutrition_plan_discussion");
    expect(nutrition).toBeTruthy();
    expect(nutrition.scheduledAt > consult.scheduledAt).toBe(true);
    // And nothing starts out overdue.
    expect(rows.every((r) => r.t.dueAt > T0)).toBe(true);
  });

  it("a start date 3 days back no longer puts the Day-3 call on the same slot as the welcome call", async () => {
    const { patient } = await w.newPatient(w.actors.ops, { enrollmentDate: "2026-10-30", startDate: "2026-10-30" });
    const welcome = await taskByKey(patient.id, "welcome_contact");
    const consult = await taskByKey(patient.id, "initial_consultation");
    const day3 = await taskByKey(patient.id, "nutrition_plan_discussion");
    expect(dateStr(welcome.scheduledAt)).toBe("2026-11-02");
    expect(consult.scheduledAt > welcome.scheduledAt).toBe(true);
    expect(dateStr(day3.scheduledAt) > dateStr(consult.scheduledAt)).toBe(true);
  });

  it("a long-standing patient registered late gets onboarding first, then joins the calendar", async () => {
    const { patient } = await w.newPatient(w.actors.ops, { enrollmentDate: "2026-09-20", startDate: "2026-09-20" });
    const rows = await journeyTasks(patient.id);
    const onboarding = rows.filter((r) => r.m.isOnboarding);
    expect(onboarding.map((r) => r.m.key).sort()).toEqual(["admin_onboarding", "initial_consultation", "welcome_contact"]);
    const lastOnboarding = onboarding.map((r) => dateStr(r.t.scheduledAt)).sort().at(-1)!;
    expect(rows.filter((r) => !r.m.isOnboarding).every((r) => dateStr(r.t.scheduledAt) > lastOnboarding)).toBe(true);
  });

  it("registration on a Saturday evening puts onboarding on Monday morning, in order", async () => {
    const satEvening = at("2026-11-07", "19:30");
    const { patient } = await w.newPatient(w.actors.ops, { enrollmentDate: "2026-11-07", startDate: "2026-11-07" }, satEvening);
    const welcome = await taskByKey(patient.id, "welcome_contact");
    const consult = await taskByKey(patient.id, "initial_consultation");
    expect(dateStr(welcome.scheduledAt)).toBe("2026-11-09");
    expect(inTz(welcome.scheduledAt).getHours()).toBe(9);
    expect(dateStr(consult.scheduledAt)).toBe("2026-11-10");
    const rows = await journeyTasks(patient.id);
    expect(rows.some((r) => isSunday(r.t.scheduledAt) || isSunday(r.t.dueAt))).toBe(false);
  });
});

describe("patients registered before the fix get their onboarding back", () => {
  it("re-opens skipped onboarding steps once, in order, from the next working slot", async () => {
    const { patient } = await w.newPatient(w.actors.ops, { enrollmentDate: "2026-10-27", startDate: "2026-10-27" });
    // Recreate what the old version stored: onboarding milestones skipped, no onboarding tasks, onboarding "completed".
    await withSystem(async (tx) => {
      const ms = await tx.select().from(journeyMilestones).where(and(eq(journeyMilestones.patientId, patient.id), eq(journeyMilestones.isOnboarding, true)));
      for (const m of ms) {
        await tx.update(journeyMilestones).set({ status: "not_applicable", statusReason: AUTO_SKIP_REASON }).where(eq(journeyMilestones.id, m.id));
        await tx.update(tasks).set({ status: "not_applicable", dedupeKey: `legacy:${m.id}` }).where(eq(tasks.milestoneId, m.id));
      }
      await tx.update(patients).set({ onboardingStatus: "completed" }).where(eq(patients.id, patient.id));
    });
    // Not for patients registered long ago.
    expect(await withSystem((tx) => restoreSkippedOnboarding(tx, new Date(T0.getTime() + 40 * 86400_000)))).toBe(0);

    const repairAt = at("2026-11-03", "14:00"); // Tuesday afternoon
    expect(await withSystem((tx) => restoreSkippedOnboarding(tx, repairAt))).toBe(1);
    const open = (await journeyTasks(patient.id)).filter((r) => r.m.isOnboarding && r.t.status === "open");
    const byKey = Object.fromEntries(open.map((r) => [r.m.key, r.t]));
    expect(Object.keys(byKey).sort()).toEqual(["admin_onboarding", "initial_consultation", "welcome_contact"]);
    expect(dateStr(byKey.welcome_contact.scheduledAt)).toBe("2026-11-03");
    expect(byKey.welcome_contact.scheduledAt >= repairAt).toBe(true);
    expect(dateStr(byKey.initial_consultation.scheduledAt)).toBe("2026-11-04");
    expect(byKey.welcome_contact.assigneeId).toBe(w.actors.nutA1.id);
    const [p] = await withSystem((tx) => tx.select().from(patients).where(eq(patients.id, patient.id)));
    expect(p.onboardingStatus).toBe("in_progress");
    expect(p.onboardingSlaDueAt! > repairAt).toBe(true);
    const notes = await withSystem((tx) => tx.select().from(notifications).where(and(eq(notifications.patientId, patient.id), eq(notifications.userId, w.actors.nutA1.id), like(notifications.title, "Onboarding call added%"))));
    expect(notes).toHaveLength(1);
    // Safe to run again.
    expect(await withSystem((tx) => restoreSkippedOnboarding(tx, repairAt))).toBe(0);
  });
});

describe("no tasks on Sundays", () => {
  const sunday = at("2026-11-08", "10:00");

  it("people cannot pick a Sunday for an ad-hoc task, a reschedule or an agreed follow-up", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const nut = w.actors.nutA1;
    await expect(withActor(nut, (tx) => createAdhocTask(tx, nut, { patientId: patient.id, title: "Check meal photos", scheduledAt: sunday }, T0))).rejects.toThrow(/Sunday is not a working day/);
    const welcome = await taskByKey(patient.id, "welcome_contact");
    await expect(withActor(nut, (tx) => rescheduleTask(tx, nut, welcome.id, { scheduledAt: sunday, reasonCategory: "patient_request", note: "Patient asked for the weekend" }, T0))).rejects.toThrow(/Sunday is not a working day/);
    const now = new Date(welcome.scheduledAt.getTime() + hours(1));
    await expect(finish(nut, welcome.id, goodOutcome(now, { nextFollowUpAt: sunday, scheduleExtraFollowUp: true }), now)).rejects.toThrow(/Sunday is not a working day/);
  });

  it("an unanswered call on Saturday is retried on Monday, not Sunday", async () => {
    const { patient } = await w.newPatient(w.actors.ops, { enrollmentDate: "2026-11-02", startDate: "2026-11-02" });
    const adherence = await taskByKey(patient.id, "adherence_checkin"); // day 5 = Saturday 7 Nov
    expect(dateStr(adherence.scheduledAt)).toBe("2026-11-07");
    const now = new Date(adherence.scheduledAt.getTime() + hours(1));
    const res = await finish(w.actors.nutA1, adherence.id, { outcome: "contact_unsuccessful", contactMethod: "phone_call", contactAt: now, patientResponded: false, summary: "Called twice, no answer." }, now);
    const [retry] = await withSystem((tx) => tx.select().from(tasks).where(eq(tasks.id, res.retryTaskId!)));
    expect(dateStr(retry.scheduledAt)).toBe("2026-11-09");
  });

  it("early reminders for a Monday task are sent on Saturday, not Sunday", async () => {
    const { patient } = await w.newPatient(w.actors.ops, { enrollmentDate: "2026-11-02", startDate: "2026-11-02" });
    const monday = (await journeyTasks(patient.id)).find((r) => dateStr(r.t.scheduledAt) === "2026-11-09")!;
    expect(monday).toBeTruthy();
    const rs = await withSystem((tx) => tx.select().from(reminders).where(eq(reminders.taskId, monday.t.id)));
    expect(rs.some((r) => isSunday(r.fireAt))).toBe(false);
    expect(rs.find((r) => r.kind === "before_24h")?.fireAt && dateStr(rs.find((r) => r.kind === "before_24h")!.fireAt)).toBe("2026-11-07");
  });

  it("tasks already sitting on a Sunday are moved to Monday by the scheduler", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const legacy = await taskByKey(patient.id, "lifestyle_review");
    const sundayAt = at("2026-11-15", "10:30");
    await withSystem((tx) => tx.update(tasks).set({ scheduledAt: sundayAt, dueAt: new Date(sundayAt.getTime() + hours(8)) }).where(eq(tasks.id, legacy.id)));
    const moved = await withSystem((tx) => moveTasksOffNonWorkingDays(tx, T0));
    expect(moved).toBeGreaterThanOrEqual(1);
    const [after] = await withSystem((tx) => tx.select().from(tasks).where(eq(tasks.id, legacy.id)));
    expect(dateStr(after.scheduledAt)).toBe("2026-11-16");
    expect(inTz(after.scheduledAt).getHours()).toBe(10);
    const logs = await withSystem((tx) => tx.select().from(taskActivityLogs).where(and(eq(taskActivityLogs.taskId, legacy.id), eq(taskActivityLogs.action, "rescheduled"))));
    expect(logs).toHaveLength(1);
    expect(await withSystem((tx) => moveTasksOffNonWorkingDays(tx, T0))).toBe(0); // nothing left to move
  });
});

describe("review calls every 15 days", () => {
  const reviewCalls = (patientId: string) =>
    withSystem((tx) => tx.select().from(tasks).where(and(eq(tasks.patientId, patientId), eq(tasks.taskType, "review_call"))));
  const open = <T extends { status: string }>(rows: T[]) => rows.filter((r) => r.status === "open" || r.status === "in_progress");

  it("counts the cycle from the joining date", () => {
    expect(nextReviewDate("2026-10-05", 15, null, "2026-12-24")).toBe("2027-01-03");
    expect(nextReviewDate("2026-10-05", 15, null, "2026-10-06")).toBe("2026-10-20");
    expect(nextReviewDate("2026-10-05", 15, "2026-11-04", "2026-11-04")).toBe("2026-11-19");
    expect(nextReviewDate("2026-10-31", 15, null, "2026-11-15")).toBe("2026-11-15");
  });

  it("bulk setup for October joiners creates one review call each, and only for them", async () => {
    const oct = await w.newPatient(w.actors.ops, { enrollmentDate: "2026-10-05", startDate: "2026-10-05" });
    const nov = await w.newPatient(w.actors.ops, { enrollmentDate: "2026-11-02", startDate: "2026-11-02" });
    const admin = w.actors.admin;
    const res = await withActor(admin, (tx) => bulkSetReviewCalls(tx, admin, { joinedFrom: "2026-10-01", joinedTo: "2026-10-31", everyDays: 15 }, T0));
    expect(res.updated).toBeGreaterThanOrEqual(1);
    const [p] = await withSystem((tx) => tx.select().from(patients).where(eq(patients.id, oct.patient.id)));
    expect(p.reviewCallEveryDays).toBe(15);
    expect(p.reviewCallStartDate).toBe("2026-10-05");
    expect(await reviewCalls(nov.patient.id)).toHaveLength(0);
    const calls = open(await reviewCalls(oct.patient.id));
    expect(calls).toHaveLength(1);
    expect(calls[0].dedupeKey!.endsWith(":2026-11-04")).toBe(true); // 5 Oct + 30 days
    expect(isSunday(calls[0].scheduledAt)).toBe(false);
    expect(calls[0].assigneeId).toBe(w.actors.nutA1.id);
    const consult = await taskByKey(oct.patient.id, "initial_consultation");
    expect(dateStr(calls[0].scheduledAt) > dateStr(consult.scheduledAt)).toBe(true); // never before onboarding
    // Running the job again never duplicates while one is open.
    expect(await withSystem((tx) => ensureReviewCalls(tx, T0))).toBe(0);
    expect(open(await reviewCalls(oct.patient.id))).toHaveLength(1);

    // Finishing it creates the next one, 15 days later on the cycle.
    const now = new Date(calls[0].scheduledAt.getTime() + hours(1));
    await finish(w.actors.nutA1, calls[0].id, goodOutcome(now), now);
    expect(await withSystem((tx) => ensureReviewCalls(tx, now))).toBe(1);
    const next = open(await reviewCalls(oct.patient.id));
    expect(next).toHaveLength(1);
    expect(next[0].dedupeKey!.endsWith(":2026-11-19")).toBe(true);
  });

  it("can be stopped per patient, and nutritionists cannot change the cycle", async () => {
    const { patient } = await w.newPatient(w.actors.ops, { enrollmentDate: "2026-10-12", startDate: "2026-10-12" });
    const tl = w.actors.tlA;
    await withActor(tl, (tx) => setReviewCallSchedule(tx, tl, patient.id, { everyDays: 15 }, T0));
    expect(open(await reviewCalls(patient.id))).toHaveLength(1);
    const nut = w.actors.nutA1;
    await expect(withActor(nut, (tx) => setReviewCallSchedule(tx, nut, patient.id, { everyDays: 7 }, T0))).rejects.toThrow();
    await withActor(tl, (tx) => setReviewCallSchedule(tx, tl, patient.id, { everyDays: null }, T0));
    const after = await reviewCalls(patient.id);
    expect(open(after)).toHaveLength(0);
    expect(after.every((t) => t.status === "cancelled")).toBe(true);
    expect(await withSystem((tx) => ensureReviewCalls(tx, T0))).toBe(0);
    // Switching it back on (same cycle as before) brings the call back.
    await withActor(tl, (tx) => setReviewCallSchedule(tx, tl, patient.id, { everyDays: 15 }, T0));
    const again = open(await reviewCalls(patient.id));
    expect(again).toHaveLength(1);
    expect(again[0].dedupeKey!.endsWith(":2026-11-11")).toBe(true);
  });

  it("stops at the end of the membership", async () => {
    const { patient } = await w.newPatient(w.actors.ops, { enrollmentDate: "2026-10-20", startDate: "2026-10-20" }); // 3-month plan → ends 20 Jan
    const admin = w.actors.admin;
    await withActor(admin, (tx) => setReviewCallSchedule(tx, admin, patient.id, { everyDays: 30, startDate: "2026-12-25" }, T0));
    // Cycle dates: 24 Jan (after the membership ends) → nothing is created.
    const calls = await withSystem((tx) => tx.select().from(tasks).where(and(eq(tasks.patientId, patient.id), eq(tasks.taskType, "review_call"), inArray(tasks.status, ["open", "in_progress"]), like(tasks.dedupeKey, "review-call:%"))));
    expect(calls).toHaveLength(0);
  });
});
