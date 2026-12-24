import { beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { setupWorld, T0, type World } from "./helpers";
import { asSystem, withActor, withSystem } from "@/server/db";
import { auditLogs, notifications, patientMetrics, patients, pointTransactions, tasks } from "@/server/db/schema";
import { can } from "@/server/auth/permissions";
import { getPatientDetail, listPatients } from "@/server/services/patients";
import { assignPatient } from "@/server/services/assignment";
import { completeTask, listTasks } from "@/server/services/tasks";
import { approveRedemption } from "@/server/services/redemptions";
import { postLedger } from "@/server/services/rewards";
import { performance } from "@/server/services/performance";
import { recordMetric } from "@/server/services/health";
import { AppError, pgCode } from "@/server/errors";

let w: World;
let pA: string; // assigned to nutA1 (team A)
let pB: string; // assigned to nutB1 (team B)

beforeAll(async () => {
  w = await setupWorld();
  pA = (await w.newPatient(w.actors.ops)).patient.id;
  pB = (await w.newPatient(w.actors.ops, { nutritionistId: w.actors.nutB1.id })).patient.id;
});

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "OK";
  } catch (e) {
    return e instanceof AppError ? e.code : pgCode(e) ?? String(e);
  }
};

describe("role-based permissions (service layer)", () => {
  it("grants actions per role", async () => {
    await withSystem(async (tx) => {
      expect(await can(tx, w.actors.ops, "patients.create")).toBe(true);
      expect(await can(tx, w.actors.nutA1, "patients.create")).toBe(false);
      expect(await can(tx, w.actors.nutA1, "clinical.record")).toBe(true);
      expect(await can(tx, w.actors.ops, "clinical.record")).toBe(false);
      expect(await can(tx, w.actors.tlA, "tasks.verify")).toBe(true);
      expect(await can(tx, w.actors.tlA, "rewards.approve_redemptions")).toBe(false);
      expect(await can(tx, w.actors.admin, "settings.manage")).toBe(true);
    });
  });

  it("blocks a nutritionist from creating patients", async () => {
    expect(await code(w.newPatient(w.actors.nutA1))).toBe("FORBIDDEN");
  });

  it("blocks operations from recording clinical metrics", async () => {
    expect(await code(withActor(w.actors.ops, (tx) => recordMetric(tx, w.actors.ops, pA, { metricType: "weight", value: 70, unit: "kg", measuredAt: T0, source: "patient_reported" })))).toBe("FORBIDDEN");
  });

  it("prevents a team leader reassigning outside their team", async () => {
    expect(await code(withActor(w.actors.tlA, (tx) => assignPatient(tx, w.actors.tlA, { patientId: pA, nutritionistId: w.actors.nutB1.id, reason: "Trying cross-team move" })))).toBe("FORBIDDEN");
    expect(await code(withActor(w.actors.tlA, (tx) => assignPatient(tx, w.actors.tlA, { patientId: pA, nutritionistId: w.actors.nutA2.id, reason: "Balancing workload within team" })))).toBe("OK");
    await withActor(w.actors.admin, (tx) => assignPatient(tx, w.actors.admin, { patientId: pA, nutritionistId: w.actors.nutA1.id, reason: "Restore for later tests" }));
  });

  it("prevents an employee from completing someone else's task", async () => {
    const [t] = await withSystem((tx) => tx.select().from(tasks).where(eq(tasks.patientId, pB)).limit(1));
    expect(await code(withActor(w.actors.nutA1, (tx) => completeTask(tx, w.actors.nutA1, t.id, { outcome: "completed", contactMethod: "phone_call", contactAt: T0, patientResponded: true, summary: "x".repeat(100) }, T0)))).not.toBe("OK");
  });

  it("prevents non-admins from approving redemptions", async () => {
    expect(await code(withActor(w.actors.tlA, (tx) => approveRedemption(tx, w.actors.tlA, "00000000-0000-0000-0000-000000000000", {})))).toBe("FORBIDDEN");
  });
});

describe("row-level security (database layer)", () => {
  it("nutritionists only see their assigned patients — even with raw queries", async () => {
    const seen = await withActor(w.actors.nutA1, (tx) => tx.select({ id: patients.id }).from(patients));
    expect(seen.map((r) => r.id)).toContain(pA);
    expect(seen.map((r) => r.id)).not.toContain(pB);
    expect(await code(withActor(w.actors.nutA1, (tx) => getPatientDetail(tx, w.actors.nutA1, pB)))).toBe("NOT_FOUND");
    const list = await withActor(w.actors.nutA1, (tx) => listPatients(tx, w.actors.nutA1, {}));
    expect(list.every((p) => p.nutritionistId === w.actors.nutA1.id)).toBe(true);
  });

  it("team leaders see their team's patients only", async () => {
    const seen = await withActor(w.actors.tlA, (tx) => tx.select({ id: patients.id }).from(patients));
    expect(seen.map((r) => r.id)).toEqual([pA]);
  });

  it("operations can see patients but never clinical metrics", async () => {
    await withActor(w.actors.nutA1, (tx) => recordMetric(tx, w.actors.nutA1, pA, { metricType: "weight", value: 72, unit: "kg", measuredAt: T0, source: "patient_reported" }, T0));
    const asOps = await withActor(w.actors.ops, (tx) => tx.select().from(patientMetrics));
    expect(asOps).toHaveLength(0);
    const asNut = await withActor(w.actors.nutA1, (tx) => tx.select().from(patientMetrics));
    expect(asNut.length).toBeGreaterThan(0);
  });

  it("a session without an identity sees nothing", async () => {
    const { db } = await import("@/server/db");
    const rows = await db.select({ id: patients.id }).from(patients);
    expect(rows).toHaveLength(0);
  });

  it("staff cannot write notifications for other users or point entries directly", async () => {
    expect(await code(withActor(w.actors.nutA1, (tx) => tx.insert(notifications).values({ userId: w.actors.nutA2.id, category: "system", title: "x", body: "x", previewText: "x", dedupeKey: "forged" })))).toBe("42501");
    expect(await code(withActor(w.actors.nutA1, (tx) => tx.insert(pointTransactions).values({ employeeId: w.actors.nutA1.id, seq: 99, entryType: "award_confirmed", points: 1000, reason: "forged", idempotencyKey: "forged", createdAt: T0, prevHash: "x", hash: "y" })))).toBe("42501");
  });

  it("the ledger and audit log are append-only", async () => {
    await withSystem((tx) => postLedger(tx, { employeeId: w.actors.nutA1.id, entryType: "adjustment", points: 5, reason: "test", idempotencyKey: "perm-test-1" }));
    const err1 = await code(withSystem((tx) => tx.update(pointTransactions).set({ points: 5000 })));
    expect(err1).toBe("42501");
    // No DELETE policy exists, so RLS filters every row out (and the trigger is a backstop).
    const before = await withSystem((tx) => tx.select({ c: sql<number>`count(*)::int` }).from(auditLogs));
    await code(withSystem((tx) => tx.delete(auditLogs)));
    const after = await withSystem((tx) => tx.select({ c: sql<number>`count(*)::int` }).from(auditLogs));
    expect(after[0].c).toBe(before[0].c);
    expect(before[0].c).toBeGreaterThan(0);
    const err3 = await code(withSystem((tx) => tx.execute(sql`truncate point_transactions`)));
    expect(err3).toBe("42501");
  });

  it("tasks cannot be deleted by staff", async () => {
    const err = await code(withActor(w.actors.admin, (tx) => tx.delete(tasks).where(eq(tasks.patientId, pA))));
    expect(err).toBe("42501");
  });

  it("listTasks for a nutritionist never returns another nutritionist's tasks", async () => {
    const mine = await withActor(w.actors.nutA1, (tx) => listTasks(tx, w.actors.nutA1, { scope: "open", assigneeId: "all" }, T0));
    expect(mine.every((t) => t.patientId === pA)).toBe(true);
  });

  it("leaderboard rows contain aggregates only (no patient data)", async () => {
    const rows = await withActor(w.actors.nutA1, (tx) => performance(tx, { from: new Date(T0.getTime() - 86400_000 * 30), to: new Date(T0.getTime() + 86400_000) }, T0));
    const keys = Object.keys(rows[0]);
    expect(keys.some((k) => /patientName|patientCode|fullName|phone/.test(k))).toBe(false);
    void asSystem;
  });
});
