import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { setupWorld, T0, at, hours, taskByKey, goodOutcome, type World } from "./helpers";
import { withActor, withSystem } from "@/server/db";
import { escalations, followUpRecords, patients, pointTransactions, tasks } from "@/server/db/schema";
import { completeTask, createAdhocTask, rescheduleTask, startTask, verifyTask } from "@/server/services/tasks";
import { decideAppeal, fileAppeal, getWallet, verifyLedger } from "@/server/services/rewards";
import { updateSettingsSection, getSettings } from "@/server/settings";
import { AppError } from "@/server/errors";

let w: World;
beforeAll(async () => { w = await setupWorld(); });

const nut = () => w.actors.nutA1;
const complete = (taskId: string, now: Date, over = {}) => withActor(nut(), (tx) => completeTask(tx, nut(), taskId, goodOutcome(new Date(now.getTime() - 10 * 60_000), over), now));
const wallet = () => withSystem((tx) => getWallet(tx, nut().id));
const ledger = (taskId: string) => withSystem((tx) => tx.select().from(pointTransactions).where(eq(pointTransactions.taskId, taskId)));

describe("task completion requires a documented outcome", () => {
  it("rejects a completion without enough documentation", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const t = await taskByKey(patient.id, "welcome_contact");
    const now = at("2026-11-02", "12:30");
    await expect(withActor(nut(), (tx) => completeTask(tx, nut(), t.id, { outcome: "completed", contactMethod: "phone_call", contactAt: now, patientResponded: true, summary: "Called." }, now))).rejects.toBeInstanceOf(AppError);
    await expect(withActor(nut(), (tx) => completeTask(tx, nut(), t.id, { ...goodOutcome(now), patientResponded: false }, now))).rejects.toThrow(/responded/);
    await expect(withActor(nut(), (tx) => completeTask(tx, nut(), t.id, goodOutcome(new Date(now.getTime() + hours(3))), now))).rejects.toThrow(/future/);
    const [still] = await withSystem((tx) => tx.select().from(tasks).where(eq(tasks.id, t.id)));
    expect(still.status).toBe("open");
  });

  it("refuses to complete a far-future task early", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const t = await taskByKey(patient.id, "first_weekly_review");
    await expect(complete(t.id, at("2026-11-02", "13:00"))).rejects.toThrow(/scheduled for/);
  });
});

describe("point awarding", () => {
  it("awards on-time points once, records them in the ledger and updates the wallet", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const t = await taskByKey(patient.id, "welcome_contact");
    const before = await wallet();
    await withActor(nut(), (tx) => startTask(tx, nut(), t.id, at("2026-11-02", "12:00")));
    const res = await complete(t.id, at("2026-11-02", "12:30"));
    expect(res.status).toBe("completed");
    expect(res.onTime).toBe(true);
    expect(res.awards.find((a) => a.ruleCode === "followup_on_time")).toMatchObject({ status: "confirmed", points: 10 });
    const after = await wallet();
    expect(after.availablePoints - before.availablePoints).toBe(10);
    expect(after.lifetimePoints - before.lifetimePoints).toBe(10);
    // Duplicate completion is blocked and no extra points appear.
    await expect(complete(t.id, at("2026-11-02", "12:40"))).rejects.toThrow(/duplicate completion prevented/);
    expect((await ledger(t.id)).length).toBe(1);
    const [rec] = await withSystem((tx) => tx.select().from(followUpRecords).where(eq(followUpRecords.taskId, t.id)));
    expect(rec.completenessScore).toBe(100);
  });

  it("gives no on-time points for a late completion — and says why", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const t = await taskByKey(patient.id, "welcome_contact");
    const res = await complete(t.id, new Date(t.dueAt.getTime() + hours(5)));
    expect(res.onTime).toBe(false);
    expect(res.awards.find((a) => a.ruleCode === "followup_on_time")).toMatchObject({ status: "skipped", reason: "Completed after the due time" });
    expect(await ledger(t.id)).toHaveLength(0);
  });

  it("never rewards or penalises unsuccessful contact, and schedules a retry that can earn once", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const t = await taskByKey(patient.id, "welcome_contact");
    const now = at("2026-11-02", "12:30");
    const res = await withActor(nut(), (tx) => completeTask(tx, nut(), t.id, { outcome: "contact_unsuccessful", contactMethod: "phone_call", contactAt: now, patientResponded: false, summary: "Called twice, no answer; WhatsApp sent." }, now));
    expect(res.status).toBe("unsuccessful");
    expect(res.awards[0].status).toBe("skipped");
    expect(res.retryTaskId).toBeTruthy();
    const [retry] = await withSystem((tx) => tx.select().from(tasks).where(eq(tasks.id, res.retryTaskId!)));
    expect(retry.attemptNumber).toBe(2);
    expect(retry.milestoneId).toBe(t.milestoneId);
    expect(retry.assigneeId).toBe(nut().id);
    const done = await complete(retry.id, new Date(retry.scheduledAt.getTime() + hours(1)));
    expect(done.awards.find((a) => a.ruleCode === "followup_on_time")?.status).toBe("confirmed");
    const [p] = await withSystem((tx) => tx.select().from(patients).where(eq(patients.id, patient.id)));
    expect(p.engagementStatus).toBe("engaged");
  });

  it("ad-hoc follow-ups are tracked but never point-eligible", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const t = await withActor(nut(), (tx) => createAdhocTask(tx, nut(), { patientId: patient.id, title: "Extra check-in", scheduledAt: at("2026-11-02", "15:00") }, T0));
    const res = await complete(t.id, at("2026-11-02", "15:30"));
    expect(res.awards[0]).toMatchObject({ status: "skipped" });
    expect(await ledger(t.id)).toHaveLength(0);
  });

  it("keeps review-required points pending until a team leader decides; rejection is explained and appealable", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const t = await taskByKey(patient.id, "day30_monthly_review");
    const when = new Date(t.scheduledAt.getTime() + hours(1));
    const before = await wallet();
    const res = await complete(t.id, when);
    expect(res.awards.find((a) => a.ruleCode === "monthly_review_on_time")?.status).toBe("pending");
    expect((await wallet()).pendingPoints - before.pendingPoints).toBe(25);
    await expect(withActor(nut(), (tx) => verifyTask(tx, nut(), t.id, { decision: "approved", note: "self approval" }, when))).rejects.toBeInstanceOf(AppError);
    await expect(withActor(w.actors.tlB, (tx) => verifyTask(tx, w.actors.tlB, t.id, { decision: "approved", note: "wrong team" }, when))).rejects.toBeInstanceOf(AppError); // hidden by RLS
    await withActor(w.actors.tlA, (tx) => verifyTask(tx, w.actors.tlA, t.id, { decision: "rejected", note: "Monthly comparison with baseline habits is missing from the summary." }, when));
    const afterReject = await wallet();
    expect(afterReject.pendingPoints).toBe(before.pendingPoints);
    const docPoints = res.awards.find((a) => a.ruleCode === "documentation_complete" && a.status === "confirmed")?.points ?? 0;
    expect(docPoints).toBe(5); // documentation award is independent of the review-gated rule
    expect(afterReject.availablePoints).toBe(before.availablePoints + docPoints);
    const appeal = await withActor(nut(), (tx) => fileAppeal(tx, nut(), { taskId: t.id, reason: "The comparison is in the uploaded consultation note, page 2." }, when));
    await withActor(w.actors.admin, (tx) => decideAppeal(tx, w.actors.admin, appeal.id, { decision: "upheld", note: "Evidence found in the attached note.", points: 25 }, when));
    expect((await wallet()).availablePoints - before.availablePoints).toBe(25 + docPoints);
  });

  it("confirms pending points when evidence is approved", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const t = await taskByKey(patient.id, "day60_progress_evaluation");
    const when = new Date(t.scheduledAt.getTime() + hours(1));
    const before = await wallet();
    await complete(t.id, when);
    await withActor(w.actors.tlA, (tx) => verifyTask(tx, w.actors.tlA, t.id, { decision: "approved", note: "Clear documentation", documentationScore: 5 }, when));
    const after = await wallet();
    expect(after.availablePoints - before.availablePoints).toBeGreaterThanOrEqual(25);
    expect(after.pendingPoints).toBe(before.pendingPoints);
  });

  it("flags copy-pasted documentation for review instead of auto-awarding", async () => {
    const a = await w.newPatient(w.actors.ops);
    const b = await w.newPatient(w.actors.ops);
    const ta = await taskByKey(a.patient.id, "lifestyle_review");
    const tb = await taskByKey(b.patient.id, "lifestyle_review");
    const when = new Date(ta.scheduledAt.getTime() + hours(1));
    const summary = "Reviewed daily routine, activity, sleep and stress triggers in detail and agreed on a walking slot after lunch on weekdays.";
    await complete(ta.id, when, { summary });
    const res = await complete(tb.id, new Date(when.getTime() + hours(1)), { summary });
    expect(res.flags).toContain("duplicate_summary_text");
    expect(res.awards.every((x) => x.status === "pending" || x.status === "skipped")).toBe(true);
    const [row] = await withSystem((tx) => tx.select().from(tasks).where(eq(tasks.id, tb.id)));
    expect(row.verificationStatus).toBe("pending");
  });

  it("applies the global daily cap", async () => {
    const s = await withSystem((tx) => getSettings(tx));
    await withSystem((tx) => updateSettingsSection(tx, w.actors.admin, "rewards", { ...s.rewards, globalDailyCap: 15 }));
    const p1 = await w.newPatient(w.actors.ops, { nutritionistId: w.actors.nutA2.id });
    const p2 = await w.newPatient(w.actors.ops, { nutritionistId: w.actors.nutA2.id });
    const n2 = w.actors.nutA2;
    const t1 = await taskByKey(p1.patient.id, "welcome_contact");
    const t2 = await taskByKey(p2.patient.id, "welcome_contact");
    const r1 = await withActor(n2, (tx) => completeTask(tx, n2, t1.id, goodOutcome(at("2026-11-02", "12:20")), at("2026-11-02", "12:30")));
    const r2 = await withActor(n2, (tx) => completeTask(tx, n2, t2.id, goodOutcome(at("2026-11-02", "12:50")), at("2026-11-02", "13:00")));
    expect(r1.awards[0].points).toBe(10);
    expect(r2.awards[0].points).toBe(5); // capped at 15/day
    await withSystem((tx) => updateSettingsSection(tx, w.actors.admin, "rewards", s.rewards));
  });

  it("awards onboarding-within-SLA once all onboarding milestones are done in time", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const admin = await taskByKey(patient.id, "admin_onboarding");
    await withActor(w.actors.ops, (tx) => completeTask(tx, w.actors.ops, admin.id, { outcome: "completed", contactMethod: "internal", contactAt: at("2026-11-02", "11:00"), patientResponded: false, summary: "Verified plan, consent and preferences.", acknowledgeMissing: true }, at("2026-11-02", "11:10")));
    await complete((await taskByKey(patient.id, "welcome_contact")).id, at("2026-11-02", "12:30"));
    const ic = await taskByKey(patient.id, "initial_consultation");
    const res = await complete(ic.id, new Date(ic.scheduledAt.getTime() + hours(1)));
    expect(res.awards.find((a) => a.ruleCode === "initial_consultation_on_time")?.status).toBe("confirmed");
    const [p] = await withSystem((tx) => tx.select().from(patients).where(eq(patients.id, patient.id)));
    expect(p.onboardingStatus).toBe("completed");
    const onb = await withSystem((tx) => tx.select().from(pointTransactions).where(eq(pointTransactions.idempotencyKey, `onboarding:${patient.id}`)));
    expect(onb).toHaveLength(1);
    expect(onb[0].points).toBe(20);
  });

  it("escalates repeated non-response into a documented outreach review", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    let t = await taskByKey(patient.id, "welcome_contact");
    for (let i = 0; i < 3; i++) {
      const now = new Date(t.scheduledAt.getTime() + hours(1));
      const r = await withActor(nut(), (tx) => completeTask(tx, nut(), t.id, { outcome: "contact_unsuccessful", contactMethod: "phone_call", contactAt: now, patientResponded: false, summary: `Attempt ${i + 1}: no answer, voicemail left.` }, now));
      if (i < 2) t = (await withSystem((tx) => tx.select().from(tasks).where(eq(tasks.id, r.retryTaskId!))))[0];
      else expect(r.escalationId).toBeTruthy();
    }
    const esc = await withSystem((tx) => tx.select().from(escalations).where(and(eq(escalations.patientId, patient.id), eq(escalations.type, "repeated_unreachable"))));
    expect(esc).toHaveLength(1);
    expect(esc[0].ownerId).toBe(w.actors.tlA.id);
    const review = await withSystem((tx) => tx.select().from(tasks).where(and(eq(tasks.patientId, patient.id), eq(tasks.taskType, "outreach_review"))));
    expect(review[0].assigneeId).toBe(w.actors.tlA.id);
    const [p] = await withSystem((tx) => tx.select().from(patients).where(eq(patients.id, patient.id)));
    expect(p.engagementStatus).toBe("unresponsive");
  });

  it("only patient/clinical reschedules move the on-time deadline", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const t = await taskByKey(patient.id, "baseline_collection");
    await withActor(nut(), (tx) => rescheduleTask(tx, nut(), t.id, { scheduledAt: new Date(t.scheduledAt.getTime() + 86400_000), reasonCategory: "employee_unavailable", note: "Training session" }, T0));
    let [row] = await withSystem((tx) => tx.select().from(tasks).where(eq(tasks.id, t.id)));
    expect(row.onTimeBasisDueAt.getTime()).toBe(t.onTimeBasisDueAt.getTime());
    await withActor(nut(), (tx) => rescheduleTask(tx, nut(), t.id, { scheduledAt: new Date(t.scheduledAt.getTime() + 2 * 86400_000), reasonCategory: "patient_request", note: "Patient travelling" }, T0));
    [row] = await withSystem((tx) => tx.select().from(tasks).where(eq(tasks.id, t.id)));
    expect(row.onTimeBasisDueAt.getTime()).toBe(row.dueAt.getTime());
    expect(row.rescheduleCount).toBe(2);
  });

  it("keeps every employee's hash chain and balances consistent", async () => {
    const v = await withSystem((tx) => verifyLedger(tx));
    expect(v.problems).toEqual([]);
    expect(v.ok).toBe(true);
  });
});
