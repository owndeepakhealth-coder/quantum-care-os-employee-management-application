import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { setupWorld, T0, at, type World } from "./helpers";
import { withActor, withSystem } from "@/server/db";
import { employeeLeaves, journeyMilestones, journeyTemplateVersions, patientJourneys, tasks, auditLogs } from "@/server/db/schema";
import { DuplicateFoundError } from "@/server/services/patients";
import { continueEndedJourneys, expandMilestones, generateJourney, journeySummary, latestPublishedVersion } from "@/server/services/journeys";
import { pickNutritionist } from "@/server/services/assignment";
import { saveTemplateVersion } from "@/server/services/config";
import { DEFAULT_90_DAY_TEMPLATE } from "@/server/defaults";
import { inTz } from "@/lib/time";

let w: World;
beforeAll(async () => { w = await setupWorld(); });

const count = (patientId: string) => withSystem(async (tx) => (await tx.select({ c: sql<number>`count(*)::int` }).from(tasks).where(eq(tasks.patientId, patientId)))[0].c);

describe("automatic onboarding & 90-day journey", () => {
  it("creates the profile, assigns, generates the full roadmap and starts SLA tracking", async () => {
    const res = await w.newPatient(w.actors.ops);
    expect(res.patient.patientCode).toMatch(/^QC-\d{4}-\d{4}$/);
    expect(res.assignedTo).toBe(w.actors.nutA1.id);
    const expected = expandMilestones(DEFAULT_90_DAY_TEMPLATE).length;
    const ms = await withSystem((tx) => tx.select().from(journeyMilestones).where(eq(journeyMilestones.patientId, res.patient.id)));
    expect(ms).toHaveLength(expected);
    // one task per milestone (+ possibly an admin "pending info" task)
    const journeyTasks = await withSystem((tx) => tx.select().from(tasks).where(and(eq(tasks.patientId, res.patient.id), eq(tasks.source, "journey"))));
    expect(journeyTasks).toHaveLength(expected);
    expect(journeyTasks.filter((t) => t.assigneeRole === "nutritionist").every((t) => t.assigneeId === w.actors.nutA1.id)).toBe(true);
    expect(journeyTasks.find((t) => t.taskType === "admin_onboarding")?.assigneeId).toBe(w.actors.ops.id);
    expect(res.patient.onboardingSlaDueAt!.getTime()).toBe(T0.getTime() + 48 * 3600_000);
    const audit = await withSystem((tx) => tx.select().from(auditLogs).where(and(eq(auditLogs.entityId, res.patient.id), eq(auditLogs.action, "patient.create"))));
    expect(audit).toHaveLength(1);
  });

  it("generation is idempotent — re-running never duplicates tasks", async () => {
    const res = await w.newPatient(w.actors.ops);
    const before = await count(res.patient.id);
    const again = await withSystem(async (tx) => {
      const v = await latestPublishedVersion(tx, w.tpl.mainTemplateId);
      return generateJourney(tx, null, { patientId: res.patient.id, membershipId: res.membership.id, templateVersionId: v.id, cycleNumber: 1, startDate: "2026-11-02", nutritionistId: w.actors.nutA1.id, operationsUserId: w.actors.ops.id }, T0);
    });
    expect(again.createdTasks).toBe(0);
    expect(await count(res.patient.id)).toBe(before);
    const journeys = await withSystem((tx) => tx.select().from(patientJourneys).where(eq(patientJourneys.patientId, res.patient.id)));
    expect(journeys).toHaveLength(1);
  });

  it("moves activities that fall on a non-working day to the next working day", async () => {
    const res = await w.newPatient(w.actors.ops);
    const ms = await withSystem((tx) => tx.select({ m: journeyMilestones, t: tasks }).from(journeyMilestones).innerJoin(tasks, eq(tasks.milestoneId, journeyMilestones.id)).where(eq(journeyMilestones.patientId, res.patient.id)));
    // Start Monday 2 Nov → day 6 is Sunday 8 Nov. No task may be scheduled on a Sunday.
    expect(ms.every(({ t }) => inTz(t.scheduledAt).getDay() !== 0)).toBe(true);
  });

  it("supports patients registered late without flooding them with overdue tasks", async () => {
    const res = await w.newPatient(w.actors.ops, { enrollmentDate: "2026-10-01", startDate: "2026-10-01" });
    const ms = await withSystem((tx) => tx.select().from(journeyMilestones).where(eq(journeyMilestones.patientId, res.patient.id)));
    expect(ms.filter((m) => m.status === "not_applicable").length).toBeGreaterThan(5);
    const overdue = await withSystem((tx) => tx.select().from(tasks).where(and(eq(tasks.patientId, res.patient.id), sql`${tasks.dueAt} < ${T0}`)));
    expect(overdue).toHaveLength(0);
  });

  it("template edits create a new version and never rewrite existing journeys", async () => {
    const first = await w.newPatient(w.actors.ops);
    const firstCount = await count(first.patient.id);
    const def = structuredClone(DEFAULT_90_DAY_TEMPLATE);
    def.milestones.push({ key: "extra_sleep_review", title: "Sleep hygiene review", taskType: "lifestyle_review", day: 20, phase: 2, role: "nutritionist", required: true, priority: "normal" });
    const v2 = await withActor(w.actors.admin, (tx) => saveTemplateVersion(tx, w.actors.admin, { templateId: w.tpl.mainTemplateId, definition: def, changeNote: "Add sleep review", publish: true }));
    expect(v2.version).toBe(2);
    expect(await count(first.patient.id)).toBe(firstCount);
    const firstJourney = await withSystem((tx) => tx.select().from(patientJourneys).where(eq(patientJourneys.patientId, first.patient.id)));
    const [v1] = await withSystem((tx) => tx.select().from(journeyTemplateVersions).where(eq(journeyTemplateVersions.id, firstJourney[0].templateVersionId)));
    expect(v1.version).toBe(1);
    const second = await w.newPatient(w.actors.ops);
    expect(second.journey.templateVersionId).toBe(v2.id);
    expect(await count(second.patient.id)).toBeGreaterThan(firstCount - 1);
  });

  it("calculates progress from completed applicable milestones, not elapsed time", async () => {
    const res = await w.newPatient(w.actors.ops);
    const later = new Date(T0.getTime() + 20 * 86400_000);
    const s = await withActor(w.actors.nutA1, (tx) => journeySummary(tx, res.patient.id, later));
    expect(s!.progress).toBe(0);
    expect(s!.expectedProgress).toBeGreaterThan(0.2);
    expect(s!.onTrack).toBe(false);
    expect(s!.dayNumber).toBe(20);
    expect(s!.currentPhase.number).toBe(2);
  });

  it("continues 6/12-month memberships into a new cycle instead of ending at day 90", async () => {
    const res = await w.newPatient(w.actors.ops, { planId: w.plan("QM-6M").id });
    const day91 = new Date(T0.getTime() + 91 * 86400_000);
    const started = await withSystem((tx) => continueEndedJourneys(tx, day91));
    expect(started).toBeGreaterThanOrEqual(1);
    const journeys = await withSystem((tx) => tx.select().from(patientJourneys).where(eq(patientJourneys.patientId, res.patient.id)));
    expect(journeys.map((j) => j.cycleNumber).sort()).toEqual([1, 2]);
    expect(journeys.find((j) => j.cycleNumber === 1)!.status).toBe("completed");
  });
});

describe("duplicate patient prevention", () => {
  it("detects a duplicate by phone and requires an explicit override", async () => {
    const res = await w.newPatient(w.actors.ops, { phone: "+91 90000 11111", fullName: "Original Fictional" });
    let err: unknown;
    try { await w.newPatient(w.actors.ops, { phone: "90000-11111", fullName: "Another Name" }); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(DuplicateFoundError);
    expect((err as DuplicateFoundError).matches[0].id).toBe(res.patient.id);
    const ok = await w.newPatient(w.actors.ops, { phone: "+91 9000011111", fullName: "Another Name", duplicateOverride: { confirmed: true, reason: "Family members share one phone" } });
    expect(ok.patient.id).not.toBe(res.patient.id);
  });

  it("detects duplicates by name + similar age", async () => {
    await w.newPatient(w.actors.ops, { fullName: "Same Name Person", age: 61 });
    await expect(w.newPatient(w.actors.ops, { fullName: "same name person", age: 62 })).rejects.toBeInstanceOf(DuplicateFoundError);
  });

  it("never stores phone numbers in plaintext", async () => {
    const res = await w.newPatient(w.actors.ops, { phone: "+91 97777 22222" });
    const raw = await withSystem((tx) => tx.execute<{ phone_enc: string; phone_hash: string }>(sql`select phone_enc, phone_hash from patients where id = ${res.patient.id}`));
    expect(raw.rows[0].phone_enc).not.toContain("97777");
    expect(raw.rows[0].phone_hash).toHaveLength(64);
  });
});

describe("workload-based assignment", () => {
  it("picks the least-loaded available nutritionist and skips staff on leave", async () => {
    const pick1 = await withSystem((tx) => pickNutritionist(tx, T0));
    expect([w.actors.nutA2.id, w.actors.nutB1.id]).toContain(pick1!.id); // nutA1 already has many patients
    await withSystem((tx) => tx.insert(employeeLeaves).values([
      { employeeId: w.actors.nutA2.id, startDate: "2026-11-01", endDate: "2026-11-05", status: "approved" },
      { employeeId: w.actors.nutB1.id, startDate: "2026-11-01", endDate: "2026-11-05", status: "approved" },
    ]));
    const pick2 = await withSystem((tx) => pickNutritionist(tx, T0));
    expect(pick2!.id).toBe(w.actors.nutA1.id);
  });

  it("leaves a patient unassigned when asked and tracks the assignment SLA", async () => {
    const res = await w.newPatient(w.actors.ops, { nutritionistId: "unassigned" });
    expect(res.assignedTo).toBeNull();
    expect(res.patient.assignmentSlaDueAt!.getTime()).toBe(at("2026-11-02", "13:00").getTime());
  });
});
