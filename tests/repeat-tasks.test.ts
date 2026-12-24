import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray, like } from "drizzle-orm";
import { setupWorld, T0, hours, taskByKey, goodOutcome, type World } from "./helpers";
import { withActor, withSystem, type Actor } from "@/server/db";
import { escalations, notifications, patients, tasks } from "@/server/db/schema";
import { completeTask, MAX_INFO_COLLECTION_ROUNDS, type OutcomeInput } from "@/server/services/tasks";
import { missingInformation } from "@/server/services/patients";
import { createEscalation } from "@/server/services/escalations";
import { notify } from "@/server/services/notifications";

/**
 * Regression tests for "the task keeps coming back after I finish it":
 *  - operations: "Collect pending onboarding information" re-created on every completion
 *  - team leaders: a new outreach review + escalation for every further unanswered call
 *  - escalations / overdue alerts staying open after the work was done
 */
let w: World;
beforeAll(async () => { w = await setupWorld(); });

const adminDone = (contactAt: Date, over: Partial<OutcomeInput> = {}): OutcomeInput => ({
  outcome: "completed", contactMethod: "internal", contactAt, patientResponded: false,
  summary: "Checked the record and called the patient about the pending details.", ...over,
});
const finish = (actor: Actor, taskId: string, input: OutcomeInput, now: Date) => withActor(actor, (tx) => completeTask(tx, actor, taskId, input, now));
const collectionTasks = (patientId: string) =>
  withSystem((tx) => tx.select().from(tasks).where(and(eq(tasks.patientId, patientId), like(tasks.dedupeKey, `missing-admin:${patientId}:%`))));
const openOf = <T extends { status: string }>(rows: T[]) => rows.filter((r) => r.status === "open" || r.status === "in_progress");

describe("pending onboarding information does not loop", () => {
  it("asks what to do with missing details instead of silently re-creating the task", async () => {
    const { patient } = await w.newPatient(w.actors.ops); // no email, no emergency contact
    const admin = await taskByKey(patient.id, "admin_onboarding");
    const now = new Date(admin.scheduledAt.getTime() + hours(1));
    await expect(finish(w.actors.ops, admin.id, adminDone(now), now)).rejects.toThrow(/Still pending: Email address, Emergency contact/);
  });

  it("keeps a single open follow-up per patient", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const before = await collectionTasks(patient.id);
    expect(openOf(before)).toHaveLength(1); // created at registration
    const admin = await taskByKey(patient.id, "admin_onboarding");
    const now = new Date(admin.scheduledAt.getTime() + hours(1));
    const res = await finish(w.actors.ops, admin.id, adminDone(now, { pendingItemsAction: "follow_up" }), now);
    expect(res.status).toBe("completed");
    expect(res.followUpTaskId).toBe(before[0].id); // re-uses the open one
    expect(await collectionTasks(patient.id)).toHaveLength(1);
  });

  it("'not available' closes the loop with no new task", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const [collect] = await collectionTasks(patient.id);
    const now = new Date(collect.scheduledAt.getTime() + hours(1));
    const res = await finish(w.actors.ops, collect.id, adminDone(now, { pendingItemsAction: "not_available", summary: "Patient has no email address and declined to give an emergency contact." }), now);
    expect(res.markedNotAvailable).toEqual(["Email address", "Emergency contact"]);
    expect(res.followUpTaskId).toBeNull();
    expect(openOf(await collectionTasks(patient.id))).toHaveLength(0);
    const [p] = await withSystem((tx) => tx.select().from(patients).where(eq(patients.id, patient.id)));
    expect(p.infoNotAvailable).toEqual(["email", "emergency_contact"]);
    const stillMissing = await withSystem((tx) => missingInformation(tx, patient.id));
    expect(stillMissing.filter((m) => m.owner === "operations")).toHaveLength(0);
    // The journey's own admin task can now be closed without choosing anything.
    const admin = await taskByKey(patient.id, "admin_onboarding");
    const later = new Date(Math.max(now.getTime(), admin.scheduledAt.getTime()) + hours(1));
    const res2 = await finish(w.actors.ops, admin.id, adminDone(later), later);
    expect(res2.followUpTaskId).toBeNull();
    expect(openOf(await collectionTasks(patient.id))).toHaveLength(0);
  });

  it(`stops after ${MAX_INFO_COLLECTION_ROUNDS} rounds; consent is handed to the operations lead, never waived`, async () => {
    const { patient } = await w.newPatient(w.actors.ops, { consent: { careDataProcessing: "pending", whatsapp: false, email: false } });
    for (let round = 1; round <= MAX_INFO_COLLECTION_ROUNDS; round++) {
      const open = openOf(await collectionTasks(patient.id));
      expect(open).toHaveLength(1);
      const now = new Date(open[0].scheduledAt.getTime() + hours(1));
      const res = await finish(w.actors.ops, open[0].id, adminDone(now, { pendingItemsAction: "follow_up", summary: `Round ${round}: called the patient, details still not received.` }), now);
      if (round < MAX_INFO_COLLECTION_ROUNDS) expect(res.followUpTaskId).toBeTruthy();
      else {
        expect(res.followUpTaskId).toBeNull();
        expect(res.markedNotAvailable).toEqual(["Email address", "Emergency contact"]);
      }
    }
    const all = await collectionTasks(patient.id);
    expect(all).toHaveLength(MAX_INFO_COLLECTION_ROUNDS);
    expect(openOf(all)).toHaveLength(0);
    const esc = await withSystem((tx) => tx.select().from(escalations).where(and(eq(escalations.patientId, patient.id), eq(escalations.type, "onboarding_info_pending"))));
    expect(esc).toHaveLength(1);
    expect(esc[0].ownerId).toBe(w.actors.ops.id); // operations lead
    expect(esc[0].reason).toMatch(/consent/i);
    const missing = await withSystem((tx) => missingInformation(tx, patient.id));
    expect(missing.map((m) => m.key)).toContain("consent"); // still visibly pending
  });
});

describe("repeated non-response creates one outreach review, not one per call", () => {
  it("does not create another review while one is open, and a documented review resets the streak", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const nut = w.actors.nutA1;
    const unreachable = (t: { id: string; scheduledAt: Date }, label: string) => {
      const now = new Date(t.scheduledAt.getTime() + hours(1));
      return finish(nut, t.id, { outcome: "contact_unsuccessful", contactMethod: "phone_call", contactAt: now, patientResponded: false, summary: `${label}: no answer, voicemail left.` }, now);
    };
    let t = await taskByKey(patient.id, "welcome_contact");
    for (let i = 1; i <= 3; i++) {
      const r = await unreachable(t, `Welcome attempt ${i}`);
      if (i < 3) t = (await withSystem((tx) => tx.select().from(tasks).where(eq(tasks.id, r.retryTaskId!))))[0];
    }
    // A different journey task also goes unanswered: no second review, no second escalation.
    const ic = await taskByKey(patient.id, "initial_consultation");
    const r4 = await unreachable(ic, "Consultation call");
    expect(r4.reviewAlreadyOpen).toBe(true);
    const escs = () => withSystem((tx) => tx.select().from(escalations).where(and(eq(escalations.patientId, patient.id), eq(escalations.type, "repeated_unreachable"))));
    const reviews = () => withSystem((tx) => tx.select().from(tasks).where(and(eq(tasks.patientId, patient.id), eq(tasks.taskType, "outreach_review"))));
    expect(await escs()).toHaveLength(1);
    expect(await reviews()).toHaveLength(1);

    // Team leader documents the review.
    const [review] = await reviews();
    const tl = w.actors.tlA;
    const when = new Date(review.scheduledAt.getTime() + hours(1));
    const done = await finish(tl, review.id, {
      outcome: "completed", contactMethod: "internal", contactAt: when, patientResponded: false,
      summary: "Reviewed all attempts with the nutritionist; agreed to try WhatsApp in the evening and to call the registered family number.",
    }, when);
    expect(done.status).toBe("completed");
    const [esc] = await escs();
    expect(esc.status).toBe("resolved");
    expect(esc.resolution).toMatch(/Outreach review documented/);
    const [p] = await withSystem((tx) => tx.select().from(patients).where(eq(patients.id, patient.id)));
    expect(p.consecutiveUnreachable).toBe(0);
    expect(p.engagementStatus).toBe("at_risk");
    // The paused welcome contact resumes once, for the nutritionist.
    expect(done.retryTaskId).toBeTruthy();
    const [resumed] = await withSystem((tx) => tx.select().from(tasks).where(eq(tasks.id, done.retryTaskId!)));
    expect(resumed.assigneeId).toBe(nut.id);
    expect(resumed.status).toBe("open");
    expect(resumed.title).toMatch(/^Retry \(attempt 4\): Welcome contact/);
    // Completing the review again is impossible (duplicate completion prevented).
    await expect(finish(tl, review.id, { outcome: "completed", contactMethod: "internal", contactAt: when, patientResponded: false, summary: "Second attempt to close the same review task here." }, when)).rejects.toThrow(/duplicate completion prevented/);
  });
});

describe("finished work clears its escalations and alerts", () => {
  it("auto-resolves 'follow-up missed' and marks overdue alerts read when the task is completed", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const nut = w.actors.nutA1;
    const t = await taskByKey(patient.id, "welcome_contact");
    const late = new Date(t.dueAt.getTime() + hours(30));
    const esc = await withSystem((tx) => createEscalation(tx, { type: "followup_missed", severity: "medium", ruleCode: "followup_missed", notifyRole: "team_leader", patientId: patient.id, taskId: t.id, reason: "Test: still incomplete after due time", dedupeKey: `followup_missed:${t.id}:test` }, late));
    await withSystem((tx) => notify(tx, { userId: nut.id, category: "overdue", title: "Overdue: Welcome contact", body: "Test", previewText: "A task is overdue.", taskId: t.id, patientId: patient.id, dedupeKey: `test-overdue:${t.id}` }, late));
    await finish(nut, t.id, goodOutcome(new Date(late.getTime() - 10 * 60_000)), late);
    const [e] = await withSystem((tx) => tx.select().from(escalations).where(eq(escalations.id, esc!.id)));
    expect(e.status).toBe("resolved");
    expect(e.resolution).toMatch(/was completed by/);
    const alerts = await withSystem((tx) => tx.select().from(notifications).where(and(eq(notifications.taskId, t.id), inArray(notifications.category, ["overdue", "reminder"]))));
    expect(alerts.length).toBeGreaterThan(0);
    expect(alerts.every((n) => n.isRead)).toBe(true);
  });

  it("never auto-resolves clinical escalations", async () => {
    const { patient } = await w.newPatient(w.actors.ops);
    const t = await taskByKey(patient.id, "welcome_contact");
    const now = new Date(t.scheduledAt.getTime() + hours(1));
    await finish(w.actors.nutA1, t.id, goodOutcome(new Date(now.getTime() - 10 * 60_000), { concerningSymptom: true, concerningSymptomDetails: "Reports dizziness in the mornings" }), now);
    const [e] = await withSystem((tx) => tx.select().from(escalations).where(and(eq(escalations.patientId, patient.id), eq(escalations.type, "clinical_concern"))));
    expect(e.status).toBe("open");
    void T0;
  });
});
