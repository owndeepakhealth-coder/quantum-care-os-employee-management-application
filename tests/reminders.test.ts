import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { setupWorld, T0, at, hours, taskByKey, goodOutcome, type World } from "./helpers";
import { withActor, withSystem } from "@/server/db";
import { escalations, notificationDeliveries, notifications, pushSubscriptions, reminders, tasks } from "@/server/db/schema";
import { processDueReminders } from "@/server/services/reminders";
import { listNotifications, markRead, notify, processDeliveries, snooze, unreadCount } from "@/server/services/notifications";
import { completeTask, rescheduleTask } from "@/server/services/tasks";
import { runTick } from "@/server/jobs/scheduler";

let w: World;
beforeAll(async () => { w = await setupWorld(); });

const remindersFor = (taskId: string) => withSystem((tx) => tx.select().from(reminders).where(eq(reminders.taskId, taskId)).orderBy(reminders.fireAt));
const notesFor = (userId: string, taskId: string) => withSystem((tx) => tx.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.taskId, taskId))));

describe("reminder scheduling", () => {
  it("schedules 24h, 1h, at-time, overdue and escalation reminders for a future task", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const t = await taskByKey(patient.id, "lifestyle_review"); // day 4
    const rs = await remindersFor(t.id);
    expect(rs.map((r) => r.kind).sort()).toEqual(["at_time", "before_1h", "before_24h", "escalation", "overdue"]);
    const by = Object.fromEntries(rs.map((r) => [r.kind, r.fireAt.getTime()]));
    expect(by.before_24h).toBe(t.scheduledAt.getTime() - hours(24));
    expect(by.before_1h).toBe(t.scheduledAt.getTime() - hours(1));
    expect(by.at_time).toBe(t.scheduledAt.getTime());
    expect(by.overdue).toBe(t.dueAt.getTime() + 60 * 60_000);
    expect(by.escalation).toBe(t.dueAt.getTime() + hours(4)); // followup_missed rule: 4 hours
  });

  it("skips the 24h reminder when it is not applicable (task less than a day away)", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const t = await taskByKey(patient.id, "welcome_contact"); // today 12:00, created 09:00
    const kinds = (await remindersFor(t.id)).map((r) => r.kind);
    expect(kinds).not.toContain("before_24h");
    expect(kinds).toContain("before_1h");
  });
});

describe("reminder processing", () => {
  it("notifies the assignee once, even if the engine runs repeatedly or concurrently", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const t = await taskByKey(patient.id, "lifestyle_review");
    const fireTime = new Date(t.scheduledAt.getTime() - hours(1) + 60_000);
    await Promise.all([processDueReminders(fireTime), processDueReminders(fireTime)]);
    await processDueReminders(fireTime);
    const ns = await notesFor(w.actors.nutA1.id, t.id);
    expect(ns.filter((n) => n.category === "reminder")).toHaveLength(2); // 24h + 1h, each exactly once
    expect(ns.every((n) => !n.previewText.includes(patient.fullName))).toBe(true); // push/email preview never contains the name
  });

  it("works with nobody logged in (scheduler tick) and escalates missed follow-ups to the team leader", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const t = await taskByKey(patient.id, "adherence_checkin");
    const afterEscalation = new Date(t.dueAt.getTime() + hours(5));
    await runTick(afterEscalation, { only: ["reminders"] });
    const ns = await notesFor(w.actors.nutA1.id, t.id);
    expect(ns.some((n) => n.category === "overdue")).toBe(true);
    const esc = await withSystem((tx) => tx.select().from(escalations).where(eq(escalations.taskId, t.id)));
    expect(esc).toHaveLength(1);
    expect(esc[0].type).toBe("followup_missed");
    expect(esc[0].ownerId).toBe(w.actors.tlA.id);
    const tl = await withSystem((tx) => tx.select().from(notifications).where(and(eq(notifications.userId, w.actors.tlA.id), eq(notifications.category, "escalation"))));
    expect(tl.length).toBeGreaterThan(0);
    // Stale pre-due reminders for an overdue task are skipped rather than sent late.
    const rs = await remindersFor(t.id);
    expect(rs.find((r) => r.kind === "before_1h")?.status).toBe("skipped");
  });

  it("cancels reminders when a task is completed", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const t = await taskByKey(patient.id, "welcome_contact");
    await withActor(w.actors.nutA1, (tx) => completeTask(tx, w.actors.nutA1, t.id, goodOutcome(at("2026-11-02", "12:20")), at("2026-11-02", "12:30")));
    const rs = await remindersFor(t.id);
    expect(rs.every((r) => r.status === "cancelled")).toBe(true);
    await processDueReminders(new Date(t.dueAt.getTime() + hours(10)));
    expect((await notesFor(w.actors.nutA1.id, t.id)).filter((n) => n.category === "overdue")).toHaveLength(0);
  });

  it("re-schedules reminders when a task moves and never fires the old ones", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const t = await taskByKey(patient.id, "nutrition_plan_discussion");
    const newTime = new Date(t.scheduledAt.getTime() + 2 * 86400_000);
    await withActor(w.actors.nutA1, (tx) => rescheduleTask(tx, w.actors.nutA1, t.id, { scheduledAt: newTime, reasonCategory: "patient_request", note: "Patient travelling" }, T0));
    const rs = await remindersFor(t.id);
    expect(rs.filter((r) => r.status === "pending").every((r) => r.dueAtSnapshot.getTime() > t.dueAt.getTime())).toBe(true);
    expect(rs.filter((r) => r.status === "cancelled").length).toBeGreaterThanOrEqual(4);
    await processDueReminders(new Date(t.scheduledAt.getTime() + 60_000)); // old at-time moment
    expect((await notesFor(w.actors.nutA1.id, t.id)).filter((n) => n.title.includes("due now"))).toHaveLength(0);
  });

  it("snoozing or reading a notification never closes the task", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const t = await taskByKey(patient.id, "lifestyle_review");
    await processDueReminders(new Date(t.scheduledAt.getTime() + 60_000));
    const [n] = await notesFor(w.actors.nutA1.id, t.id);
    await withActor(w.actors.nutA1, (tx) => snooze(tx, w.actors.nutA1, n.id, new Date(Date.now() + hours(3))));
    await withActor(w.actors.nutA1, (tx) => markRead(tx, w.actors.nutA1, "all"));
    const [row] = await withSystem((tx) => tx.select().from(tasks).where(eq(tasks.id, t.id)));
    expect(row.status).toBe("open");
    const visible = await withActor(w.actors.nutA1, (tx) => listNotifications(tx, w.actors.nutA1, {}));
    expect(visible.find((x) => x.id === n.id)).toBeUndefined(); // hidden while snoozed
    expect(await withActor(w.actors.nutA1, (tx) => unreadCount(tx, w.actors.nutA1))).toBeGreaterThanOrEqual(0);
  });
});

describe("external delivery retry", () => {
  it("retries failed deliveries with backoff, then marks them failed with a logged error", async () => {
    process.env.VAPID_PUBLIC_KEY = "invalid-key";
    process.env.VAPID_PRIVATE_KEY = "invalid-key";
    await withSystem((tx) => tx.insert(pushSubscriptions).values({ userId: w.actors.nutA2.id, endpoint: "https://push.example.invalid/sub/1", p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" }));
    const n = await withSystem((tx) => notify(tx, { userId: w.actors.nutA2.id, category: "system", title: "Test", body: "Body", previewText: "Generic preview", dedupeKey: "retry-test" }, T0));
    let now = T0;
    for (let i = 0; i < 6; i++) {
      await processDeliveries(now, 3);
      now = new Date(now.getTime() + hours(2));
    }
    const [d] = await withSystem((tx) => tx.select().from(notificationDeliveries).where(eq(notificationDeliveries.notificationId, n!.id)));
    expect(d.status).toBe("failed");
    expect(d.attempts).toBe(3);
    expect(d.lastError).toBeTruthy();
    process.env.VAPID_PUBLIC_KEY = "";
    process.env.VAPID_PRIVATE_KEY = "";
  });

  it("logs unconfigured channels as skipped (never as sent)", async () => {
    const n = await withSystem((tx) => notify(tx, { userId: w.actors.nutB1.id, category: "system", title: "T", body: "B", previewText: "P", dedupeKey: "skip-test" }, T0));
    await processDeliveries(T0);
    const [d] = await withSystem((tx) => tx.select().from(notificationDeliveries).where(eq(notificationDeliveries.notificationId, n!.id)));
    expect(d.status).toBe("skipped");
    expect(d.lastError).toMatch(/not configured/);
    void sql;
  });
});
