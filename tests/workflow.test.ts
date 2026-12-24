/**
 * The complete onboarding-to-payout workflow from the brief:
 *  1 admin creates a patient → 2 admin assigns a nutritionist → 3 journey generated →
 *  4 nutritionist receives tasks → 5 system sends reminders → 6 nutritionist documents
 *  follow-ups → 7 points validated & awarded → 8 wallet updates → 9 employee requests
 *  redemption → 10 admin approves & records payout → 11 reports reflect it.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { setupWorld, T0, at, hours, taskByKey, goodOutcome, type World } from "./helpers";
import { withActor, withSystem } from "@/server/db";
import { notifications, patientJourneys, auditLogs } from "@/server/db/schema";
import { assignPatient } from "@/server/services/assignment";
import { completeTask, listTasks, startTask } from "@/server/services/tasks";
import { processDueReminders } from "@/server/services/reminders";
import { getWallet, verifyLedger } from "@/server/services/rewards";
import { approveRedemption, markPaid, requestRedemption } from "@/server/services/redemptions";
import { buildReport } from "@/server/services/reports";
import { commandCenter } from "@/server/services/dashboard";
import { getSettings, updateSettingsSection } from "@/server/settings";

let w: World;
let patientId: string;
let redemptionId: string;

beforeAll(async () => {
  w = await setupWorld();
  const s = await withSystem((tx) => getSettings(tx));
  await withSystem((tx) => updateSettingsSection(tx, w.actors.admin, "rewards", { ...s.rewards, minRedemptionPoints: 20 }));
});

describe("onboarding → follow-up → points → payout → reports", () => {
  it("1. admin creates a new patient", async () => {
    const res = await w.newPatient(w.actors.admin, { nutritionistId: "unassigned", fullName: "Workflow Fictional Patient" });
    patientId = res.patient.id;
    expect(res.assignedTo).toBeNull();
  });

  it("2. admin assigns a nutritionist", async () => {
    const r = await withActor(w.actors.admin, (tx) => assignPatient(tx, w.actors.admin, { patientId, nutritionistId: w.actors.nutA1.id, reason: "Initial assignment" }, T0));
    expect(r.changed).toBe(true);
    expect(r.tasksMoved).toBeGreaterThan(20);
  });

  it("3. the system has generated the patient journey", async () => {
    const j = await withSystem((tx) => tx.select().from(patientJourneys).where(eq(patientJourneys.patientId, patientId)));
    expect(j).toHaveLength(1);
    expect(j[0].endDate).toBe("2027-01-31");
  });

  it("4. the nutritionist receives tasks and an assignment notification", async () => {
    const mine = await withActor(w.actors.nutA1, (tx) => listTasks(tx, w.actors.nutA1, { scope: "upcoming30" }, T0));
    expect(mine.filter((t) => t.patientId === patientId).length).toBeGreaterThan(8);
    const n = await withSystem((tx) => tx.select().from(notifications).where(and(eq(notifications.userId, w.actors.nutA1.id), eq(notifications.category, "assignment"), eq(notifications.patientId, patientId))));
    expect(n).toHaveLength(1);
  });

  it("5. the system sends reminders", async () => {
    const welcome = await taskByKey(patientId, "welcome_contact");
    await processDueReminders(new Date(welcome.scheduledAt.getTime() - hours(1) + 60_000));
    const n = await withSystem((tx) => tx.select().from(notifications).where(and(eq(notifications.userId, w.actors.nutA1.id), eq(notifications.taskId, welcome.id))));
    expect(n.some((x) => x.category === "reminder")).toBe(true);
  });

  it("6–8. the nutritionist documents follow-ups; points are validated, awarded and the wallet updates", async () => {
    const nut = w.actors.nutA1;
    const before = await withSystem((tx) => getWallet(tx, nut.id));
    const welcome = await taskByKey(patientId, "welcome_contact");
    await withActor(nut, (tx) => startTask(tx, nut, welcome.id, at("2026-11-02", "12:00")));
    const r1 = await withActor(nut, (tx) => completeTask(tx, nut, welcome.id, goodOutcome(at("2026-11-02", "12:25")), at("2026-11-02", "12:30")));
    const ic = await taskByKey(patientId, "initial_consultation");
    const r2 = await withActor(nut, (tx) => completeTask(tx, nut, ic.id, goodOutcome(new Date(ic.scheduledAt.getTime() + hours(1))), new Date(ic.scheduledAt.getTime() + hours(1) + 600_000)));
    expect(r1.awards.filter((a) => a.status === "confirmed").reduce((s, a) => s + a.points, 0)).toBe(10);
    expect(r2.awards.filter((a) => a.status === "confirmed").reduce((s, a) => s + a.points, 0)).toBe(20); // 15 on-time + 5 documentation
    const after = await withSystem((tx) => getWallet(tx, nut.id));
    expect(after.availablePoints - before.availablePoints).toBe(30);
  });

  it("9. the employee requests a cash redemption", async () => {
    const r = await withActor(w.actors.nutA1, (tx) => requestRedemption(tx, w.actors.nutA1, { amountRupees: 30, idempotencyKey: "workflow-redeem-1" }, at("2026-11-03", "18:00")));
    redemptionId = r.request.id;
    expect((await withSystem((tx) => getWallet(tx, w.actors.nutA1.id))).reservedPoints).toBe(30);
  });

  it("10. the admin approves and records the payout", async () => {
    await withActor(w.actors.admin, (tx) => approveRedemption(tx, w.actors.admin, redemptionId, { note: "Approved" }, at("2026-11-04", "10:00")));
    await withActor(w.actors.admin, (tx) => markPaid(tx, w.actors.admin, redemptionId, { method: "upi", paymentReference: "UTR-WORKFLOW-1", paidAt: at("2026-11-04", "11:00") }, at("2026-11-04", "11:05")));
    const wl = await withSystem((tx) => getWallet(tx, w.actors.nutA1.id));
    expect(wl.redeemedPoints).toBe(30);
    expect(wl.reservedPoints).toBe(0);
  });

  it("11. reports reflect the transaction correctly", async () => {
    const f = { from: at("2026-11-01", "00:00"), to: at("2026-11-30", "23:59") };
    const red = await withActor(w.actors.admin, (tx) => buildReport(tx, w.actors.admin, "redemptions", f, at("2026-11-04", "12:00")));
    const row = red.rows.find((r) => r.includes("UTR-WORKFLOW-1"));
    expect(row).toBeTruthy();
    expect(row).toContain("paid");
    const rewards = await withActor(w.actors.admin, (tx) => buildReport(tx, w.actors.admin, "rewards", f, at("2026-11-04", "12:00")));
    const nutRow = rewards.rows.find((r) => r[0] === "Test nutA1")!;
    expect(nutRow[4]).toBe(30); // redeemed in period
    const follow = await withActor(w.actors.admin, (tx) => buildReport(tx, w.actors.admin, "followups", f, at("2026-11-04", "12:00")));
    expect(follow.rows.filter((r) => r[1] && r[5] === "completed").length).toBeGreaterThanOrEqual(2);
    const cc = await withActor(w.actors.admin, (tx) => commandCenter(tx, w.actors.admin, {}, at("2026-11-04", "12:00")));
    expect(cc.patients.active).toBe(1);
    expect(cc.rewards.monthAwardedPaise).toBe(3000);
    const ledger = await withSystem((tx) => verifyLedger(tx));
    expect(ledger.ok).toBe(true);
    const trail = await withSystem((tx) => tx.select().from(auditLogs).where(eq(auditLogs.entityId, redemptionId)));
    expect(trail.map((a) => a.action)).toEqual(expect.arrayContaining(["redemption.request", "redemption.approved", "redemption.paid"]));
  });
});
