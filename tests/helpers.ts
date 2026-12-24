import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { eq } from "drizzle-orm";
import { withActor, withSystem, type Actor, type Role } from "@/server/db";
import { employees, membershipPlans, teams, users } from "@/server/db/schema";
import { seedBaseConfig } from "@/server/seed/base";
import { invalidatePermissionCache } from "@/server/auth/permissions";
import { zoned } from "@/lib/time";
import { createPatient, type PatientInput } from "@/server/services/patients";

/** Drops and re-creates the test schema, then applies all migrations. */
export async function resetDatabase() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL_TEST, max: 1 });
  await pool.query("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;");
  await migrate(drizzle(pool), { migrationsFolder: "./drizzle" });
  await pool.end();
  invalidatePermissionCache();
}

/** Monday 2 Nov 2026, 09:00 IST — a working day used as the test clock. */
export const T0 = zoned("2026-11-02", "09:00");
export const at = (date: string, time: string) => zoned(date, time);
export const hours = (n: number) => n * 3600_000;

const HASH = "scrypt$32768$8$1$c2FsdHNhbHRzYWx0c2FsdA==$" + "A".repeat(86) + "==";

export type World = Awaited<ReturnType<typeof setupWorld>>;

export async function setupWorld() {
  await resetDatabase();
  const tpl = await withSystem((tx) => seedBaseConfig(tx, { demoThresholds: true }));
  const people: [string, Role, string | null, { clinician?: boolean; opsLead?: boolean; max?: number }][] = [
    ["admin", "super_admin", null, { clinician: true, max: 0 }],
    ["tlA", "team_leader", "A", { max: 5 }],
    ["tlB", "team_leader", "B", { max: 5 }],
    ["nutA1", "nutritionist", "A", { max: 40 }],
    ["nutA2", "nutritionist", "A", { max: 40 }],
    ["nutB1", "nutritionist", "B", { max: 40 }],
    ["ops", "operations", null, { opsLead: true, max: 0 }],
  ];
  const actors: Record<string, Actor> = {};
  await withSystem(async (tx) => {
    const ids: Record<string, string> = {};
    for (const [key, role] of people) {
      const [u] = await tx.insert(users).values({ email: `${key}@test.local`, passwordHash: HASH, fullName: `Test ${key}`, handle: key.toLowerCase(), role }).returning();
      ids[key] = u.id;
    }
    const [a] = await tx.insert(teams).values({ name: "Team A", leaderId: ids.tlA }).returning();
    const [b] = await tx.insert(teams).values({ name: "Team B", leaderId: ids.tlB }).returning();
    for (const [key, role, team, o] of people) {
      const teamId = team === "A" ? a.id : team === "B" ? b.id : null;
      await tx.insert(employees).values({ userId: ids[key], employeeCode: key.toUpperCase(), teamId, maxPatients: o.max ?? 40, isClinician: Boolean(o.clinician), isOperationsLead: Boolean(o.opsLead), acceptsNewPatients: role === "nutritionist" });
      actors[key] = { id: ids[key], role, name: `Test ${key}`, email: `${key}@test.local`, teamId, isClinician: Boolean(o.clinician), isOperationsLead: Boolean(o.opsLead) };
    }
  });
  const plans = await withSystem((tx) => tx.select().from(membershipPlans));
  const plan = (code: string) => plans.find((p) => p.code === code)!;
  let n = 0;
  async function newPatient(by: Actor, over: Partial<PatientInput> = {}, now = T0) {
    n++;
    return withActor(by, (tx) =>
      createPatient(tx, by, {
        fullName: `Fictional Patient ${n} ${Math.random().toString(36).slice(2, 6)}`,
        phone: `+91 98${String(10000000 + n * 7717 + Math.floor(Math.random() * 1000)).slice(0, 8)}`,
        age: 50, planId: plan("QM-3M").id, enrollmentDate: "2026-11-02", startDate: "2026-11-02",
        nutritionistId: actors.nutA1.id, consent: { careDataProcessing: "granted", whatsapp: false, email: false },
        ...over,
      }, now),
    );
  }
  return { actors, plan, tpl, newPatient, teams: await withSystem((tx) => tx.select().from(teams)) };
}

export async function userRow(id: string) {
  return withSystem(async (tx) => (await tx.select().from(users).where(eq(users.id, id)))[0]);
}

import { and, desc } from "drizzle-orm";
import { journeyMilestones, tasks } from "@/server/db/schema";
import type { OutcomeInput } from "@/server/services/tasks";

export async function taskByKey(patientId: string, key: string, occurrence = 1) {
  return withSystem(async (tx) => {
    const rows = await tx
      .select({ t: tasks })
      .from(tasks)
      .innerJoin(journeyMilestones, eq(journeyMilestones.id, tasks.milestoneId))
      .where(and(eq(tasks.patientId, patientId), eq(journeyMilestones.key, key), eq(journeyMilestones.occurrence, occurrence)))
      .orderBy(desc(tasks.attemptNumber));
    return rows[0]?.t;
  });
}

let summarySeq = 0;
export function goodOutcome(contactAt: Date, over: Partial<OutcomeInput> = {}): OutcomeInput {
  summarySeq++;
  return {
    outcome: "completed",
    contactMethod: "phone_call",
    contactAt,
    patientResponded: true,
    summary: `Session ${summarySeq}: reviewed routine, meals, activity and the agreed plan in detail with the patient and documented the key points for the care team.`,
    barriers: "Late working hours make dinner timing difficult",
    actionsAgreed: "Walk 15 minutes after dinner on 5 days",
    nextFollowUpAt: new Date(contactAt.getTime() + 7 * 86400_000),
    durationMinutes: 25,
    ...over,
  };
}
