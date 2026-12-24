/**
 * Background scheduler. Run continuously with `npm run worker` (recommended), or
 * trigger every minute from a platform cron via POST /api/cron/tick. Every job is
 * idempotent (unique keys + status transitions + SKIP LOCKED), so overlapping or
 * repeated ticks are safe. Works whether or not any employee is logged in.
 */
import { and, eq, lt, lte, sql } from "drizzle-orm";
import { db, pool, withSystem } from "../db";
import { jobRuns, memberships, patients, sessions } from "../db/schema";
import { processDueReminders } from "../services/reminders";
import { notify, processDeliveries } from "../services/notifications";
import { escalateOverdueOnboarding, escalateUnassignedPatients } from "../services/patients";
import { continueEndedJourneys, restoreSkippedOnboarding } from "../services/journeys";
import { moveTasksOffNonWorkingDays } from "../services/workday-moves";
import { ensureReviewCalls } from "../services/review-calls";
import { getSettings } from "../settings";
import { addDaysStr, todayStr } from "@/lib/time";

type JobFn = (now: Date) => Promise<number | Record<string, unknown>>;

const JOBS: [string, JobFn][] = [
  ["onboarding_repair", (now) => withSystem((tx) => restoreSkippedOnboarding(tx, now))],
  ["working_days", (now) => withSystem((tx) => moveTasksOffNonWorkingDays(tx, now))],
  ["reminders", async (now) => (await processDueReminders(now)).sent],
  ["deliveries", (now) => processDeliveries(now)],
  ["unassigned_patients", (now) => withSystem((tx) => escalateUnassignedPatients(tx, now))],
  ["onboarding_sla", (now) => withSystem((tx) => escalateOverdueOnboarding(tx, now))],
  ["journey_cycles", (now) => withSystem((tx) => continueEndedJourneys(tx, now))],
  ["review_calls", (now) => withSystem((tx) => ensureReviewCalls(tx, now))],
  ["membership_status", (now) => withSystem(async (tx) => {
    const today = todayStr(now);
    const a = await tx.update(memberships).set({ status: "active" }).where(and(eq(memberships.status, "upcoming"), lte(memberships.startDate, today))).returning({ id: memberships.id });
    const b = await tx.update(memberships).set({ status: "expired" }).where(and(eq(memberships.status, "active"), lt(memberships.endDate, today))).returning({ id: memberships.id });
    return a.length + b.length;
  })],
  ["renewal_alerts", (now) => withSystem(async (tx) => {
    const settings = await getSettings(tx);
    const cutoff = addDaysStr(todayStr(now), settings.org.renewalWindowDays);
    const rows = await tx
      .select({ m: memberships, p: patients })
      .from(memberships)
      .innerJoin(patients, eq(patients.id, memberships.patientId))
      .where(and(eq(memberships.status, "active"), eq(patients.status, "active"), sql`${memberships.endDate} between ${todayStr(now)}::date and ${cutoff}::date`));
    let n = 0;
    for (const { m, p } of rows) {
      if (!p.assignedNutritionistId) continue;
      const created = await notify(tx, { userId: p.assignedNutritionistId, category: "system", title: `Membership renewal approaching: ${p.fullName} (${p.patientCode})`, body: `Membership ends on ${m.endDate}. Plan the continuation conversation.`, previewText: `A patient's membership (${p.patientCode}) ends soon.`, link: `/patients/${p.id}`, patientId: p.id, dedupeKey: `renewal:${m.id}` }, now);
      if (created) n++;
    }
    return n;
  })],
  ["session_cleanup", async (now) => (await db.delete(sessions).where(lt(sessions.expiresAt, new Date(now.getTime() - 30 * 86400_000))).returning({ id: sessions.id })).length],
];

export async function runTick(now = new Date(), opts: { only?: string[] } = {}) {
  const client = await pool.connect();
  const results: Record<string, unknown> = {};
  try {
    const lock = await client.query("select pg_try_advisory_lock(hashtext('qc-scheduler')) as ok");
    if (!lock.rows[0]?.ok) return { skipped: "another tick is running" };
    for (const [name, fn] of JOBS) {
      if (opts.only && !opts.only.includes(name)) continue;
      const started = new Date();
      const [run] = await db.insert(jobRuns).values({ jobName: name, startedAt: started, status: "running" }).returning();
      try {
        const out = await fn(now);
        await db.update(jobRuns).set({ status: "succeeded", finishedAt: new Date(), processed: typeof out === "number" ? out : 0, details: typeof out === "number" ? null : out }).where(eq(jobRuns.id, run.id));
        results[name] = out;
      } catch (e) {
        console.error(`[scheduler] ${name} failed`, e);
        await db.update(jobRuns).set({ status: "failed", finishedAt: new Date(), error: String((e as Error).message ?? e).slice(0, 1000) }).where(eq(jobRuns.id, run.id));
        results[name] = { error: String((e as Error).message ?? e) };
      }
    }
    await client.query("select pg_advisory_unlock(hashtext('qc-scheduler'))");
    return results;
  } finally {
    client.release();
  }
}

export async function recentJobRuns(limit = 50) {
  return db.select().from(jobRuns).orderBy(sql`${jobRuns.startedAt} desc`).limit(limit);
}
