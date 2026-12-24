import { and, desc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { asSystem, type Actor, type Tx } from "../db";
import { consultations, duplicateReviews, employeeWallets, escalations, memberships, membershipPlans, patients, payoutRecords, pointTransactions, redemptionRequests, tasks, users } from "../db/schema";
import { getSettings } from "../settings";

// Drizzle renders bare column names in single-table select lists; correlated subqueries need an explicit qualifier.
const PATIENT_ID = sql.raw('"patients"."id"');
import { addDaysStr, endOfDay, startOfDay, startOfMonth, startOfWeek, todayStr } from "@/lib/time";
import { listTasks } from "./tasks";
import { listPatients } from "./patients";
import { getWallet, pointsInRange } from "./rewards";
import { performance } from "./performance";
import { nutritionistWorkloads } from "./assignment";
import { monthlyBudgetUsage } from "./redemptions";
import { progressForPatients } from "./journeys";

/** Personal dashboard shown to every employee after login. */
export async function employeeDashboard(tx: Tx, actor: Actor, now = new Date()) {
  const settings = await getSettings(tx);
  const sod = startOfDay(now);
  const eod = endOfDay(now);
  const som = startOfMonth(now);
  const mine = eq(tasks.assigneeId, actor.id);

  const [counts] = await tx
    .select({
      todayTotal: sql<number>`count(*) filter (where ${tasks.scheduledAt} between ${sod} and ${eod})::int`,
      todayOpen: sql<number>`count(*) filter (where ${tasks.scheduledAt} <= ${eod} and ${tasks.status} in ('open','in_progress'))::int`,
      overdue: sql<number>`count(*) filter (where ${tasks.dueAt} < ${now} and ${tasks.status} in ('open','in_progress'))::int`,
      completedToday: sql<number>`count(*) filter (where ${tasks.completedAt} between ${sod} and ${eod} and ${tasks.status} in ('completed','unsuccessful','escalated'))::int`,
      next7: sql<number>`count(*) filter (where ${tasks.scheduledAt} > ${eod} and ${tasks.scheduledAt} <= ${new Date(eod.getTime() + 7 * 86400_000)} and ${tasks.status} in ('open','in_progress'))::int`,
      next30: sql<number>`count(*) filter (where ${tasks.scheduledAt} > ${eod} and ${tasks.scheduledAt} <= ${new Date(eod.getTime() + 30 * 86400_000)} and ${tasks.status} in ('open','in_progress'))::int`,
    })
    .from(tasks)
    .where(mine);

  const patientScope = actor.role === "nutritionist" || actor.role === "team_leader" ? eq(patients.assignedNutritionistId, actor.id) : undefined;
  const [pc] = await tx
    .select({
      total: sql<number>`count(*) filter (where ${patients.status} = 'active')::int`,
      awaitingOnboarding: sql<number>`count(*) filter (where ${patients.status} = 'active' and ${patients.onboardingStatus} <> 'completed')::int`,
      notResponded: sql<number>`count(*) filter (where ${patients.status} = 'active' and ${patients.engagementStatus} in ('at_risk','unresponsive'))::int`,
      attention: sql<number>`count(*) filter (where ${patients.status} = 'active' and (${patients.engagementStatus} in ('at_risk','unresponsive')
        or exists (select 1 from escalations e where e.patient_id = ${PATIENT_ID} and e.status <> 'resolved')
        or exists (select 1 from tasks t where t.patient_id = ${PATIENT_ID} and t.status in ('open','in_progress') and t.due_at < ${now})))::int`,
    })
    .from(patients)
    .where(patientScope);

  const upcomingConsultations = await tx
    .select({ c: consultations, patientName: patients.fullName, patientCode: patients.patientCode })
    .from(consultations)
    .innerJoin(patients, eq(patients.id, consultations.patientId))
    .where(and(actor.role === "operations" ? undefined : eq(consultations.nutritionistId, actor.id), eq(consultations.status, "scheduled"), gte(consultations.scheduledAt, now), lt(consultations.scheduledAt, new Date(now.getTime() + 7 * 86400_000))))
    .orderBy(consultations.scheduledAt)
    .limit(8);

  const priorities = await listTasks(tx, actor, { scope: "today", limit: 25 }, now);
  const upcoming7 = await listTasks(tx, actor, { scope: "upcoming7", limit: 15 }, now);
  const myPatients = actor.role === "operations" ? await listPatients(tx, actor, { limit: 12 }, now) : await listPatients(tx, actor, { mine: true, limit: 12 }, now);
  const progress = await progressForPatients(tx, myPatients.map((p) => p.id), now);

  const wallet = await getWallet(tx, actor.id);
  const today = await pointsInRange(tx, actor.id, sod, eod);
  const month = await pointsInRange(tx, actor.id, som, eod);
  const pendingRedemptions = await tx
    .select({ c: sql<number>`count(*)::int`, paise: sql<number>`coalesce(sum(${redemptionRequests.amountPaise}),0)::int` })
    .from(redemptionRequests)
    .where(and(eq(redemptionRequests.employeeId, actor.id), inArray(redemptionRequests.status, ["requested", "under_review", "approved", "processing"])));
  const payouts = await tx
    .select({ p: payoutRecords, code: redemptionRequests.requestCode })
    .from(payoutRecords)
    .innerJoin(redemptionRequests, eq(redemptionRequests.id, payoutRecords.redemptionId))
    .where(and(eq(redemptionRequests.employeeId, actor.id), eq(payoutRecords.status, "paid")))
    .orderBy(desc(payoutRecords.paidAt))
    .limit(3);
  const [perf] = await performance(tx, { from: new Date(eod.getTime() - 30 * 86400_000), to: eod, employeeId: actor.id }, now);

  return {
    counts: { ...counts, ...pc, upcomingConsultations: upcomingConsultations.length },
    priorities,
    upcoming7,
    upcomingConsultations,
    myPatients: myPatients.map((p) => ({ ...p, progress: progress.get(p.id)?.progress ?? 0, phase: progress.get(p.id)?.phase ?? null, dayNumber: progress.get(p.id)?.dayNumber ?? 0 })),
    rewards: {
      wallet,
      todayPoints: today.earned,
      monthPoints: month.earned,
      cashValuePaise: wallet.availablePoints * settings.rewards.paisePerPoint,
      pendingRedemptions: pendingRedemptions[0],
      payouts,
      paisePerPoint: settings.rewards.paisePerPoint,
    },
    performance: perf ?? null,
  };
}

export type CommandFilters = { from?: Date; to?: Date; teamId?: string; nutritionistId?: string; planId?: string; phase?: string; followUp?: string };

/** Founder / Super Admin command center. */
export async function commandCenter(tx: Tx, actor: Actor, f: CommandFilters = {}, now = new Date()) {
  const settings = await getSettings(tx);
  const from = f.from ?? new Date(startOfDay(now).getTime() - 29 * 86400_000);
  const to = f.to ?? endOfDay(now);
  const sow = startOfWeek(now);
  const sod = startOfDay(now);
  const eod = endOfDay(now);
  const pFilter = and(
    f.teamId ? eq(patients.teamId, f.teamId) : undefined,
    f.nutritionistId ? eq(patients.assignedNutritionistId, f.nutritionistId) : undefined,
    f.planId ? sql`exists (select 1 from memberships m where m.patient_id = ${patients.id} and m.plan_id = ${f.planId})` : undefined,
    sql`${patients.status} <> 'erased'`,
  );
  const noContactBefore = new Date(now.getTime() - settings.org.noRecentContactDays * 86400_000);
  const [p] = await tx
    .select({
      active: sql<number>`count(*) filter (where ${patients.status} = 'active')::int`,
      newThisWeek: sql<number>`count(*) filter (where ${patients.createdAt} >= ${sow})::int`,
      newInRange: sql<number>`count(*) filter (where ${patients.createdAt} between ${from} and ${to})::int`,
      assigned: sql<number>`count(*) filter (where ${patients.status} = 'active' and ${patients.assignedNutritionistId} is not null)::int`,
      unassigned: sql<number>`count(*) filter (where ${patients.status} = 'active' and ${patients.assignedNutritionistId} is null)::int`,
      onboardCohort: sql<number>`count(*) filter (where ${patients.createdAt} between ${from} and ${to} and ${patients.onboardingSlaDueAt} <= ${now})::int`,
      onboardDone: sql<number>`count(*) filter (where ${patients.createdAt} between ${from} and ${to} and ${patients.onboardingSlaDueAt} <= ${now} and ${patients.onboardingStatus} = 'completed')::int`,
      onboardWithinSla: sql<number>`count(*) filter (where ${patients.createdAt} between ${from} and ${to} and ${patients.onboardingSlaDueAt} <= ${now} and ${patients.onboardingCompletedAt} <= ${patients.onboardingSlaDueAt})::int`,
      noRecentContact: sql<number>`count(*) filter (where ${patients.status} = 'active' and ${patients.createdAt} < ${noContactBefore} and (${patients.lastContactAt} is null or ${patients.lastContactAt} < ${noContactBefore}))::int`,
      attention: sql<number>`count(*) filter (where ${patients.status} = 'active' and (${patients.engagementStatus} in ('at_risk','unresponsive')
        or exists (select 1 from escalations e where e.patient_id = ${PATIENT_ID} and e.status <> 'resolved')
        or exists (select 1 from tasks t where t.patient_id = ${PATIENT_ID} and t.status in ('open','in_progress') and t.due_at < ${now})))::int`,
    })
    .from(patients)
    .where(pFilter);

  const taskPatientFilter = sql`${tasks.patientId} in (select ${patients.id} from ${patients} where ${pFilter})`;
  const [t] = await tx
    .select({
      dueToday: sql<number>`count(*) filter (where ${tasks.dueAt} between ${sod} and ${eod} and ${tasks.status} not in ('cancelled','not_applicable'))::int`,
      handledToday: sql<number>`count(*) filter (where ${tasks.dueAt} between ${sod} and ${eod} and ${tasks.status} in ('completed','unsuccessful','escalated'))::int`,
      overdue: sql<number>`count(*) filter (where ${tasks.dueAt} < ${now} and ${tasks.status} in ('open','in_progress'))::int`,
      awaitingVerification: sql<number>`count(*) filter (where ${tasks.verificationStatus} = 'pending')::int`,
    })
    .from(tasks)
    .where(and(taskPatientFilter, f.nutritionistId ? eq(tasks.assigneeId, f.nutritionistId) : undefined));

  const renewalCutoff = addDaysStr(todayStr(now), settings.org.renewalWindowDays);
  const renewals = await tx
    .select({ m: memberships, planName: membershipPlans.name, patientName: patients.fullName, patientCode: patients.patientCode, patientId: patients.id, nutritionistName: users.fullName })
    .from(memberships)
    .innerJoin(patients, eq(patients.id, memberships.patientId))
    .innerJoin(membershipPlans, eq(membershipPlans.id, memberships.planId))
    .leftJoin(users, eq(users.id, patients.assignedNutritionistId))
    .where(and(eq(memberships.status, "active"), sql`${memberships.endDate} between ${todayStr(now)}::date and ${renewalCutoff}::date`, pFilter))
    .orderBy(memberships.endDate)
    .limit(20);

  const workloads = await nutritionistWorkloads(tx, now, f.teamId);
  const perf = await performance(tx, { from, to, teamId: f.teamId, employeeId: f.nutritionistId }, now);

  const liability = await asSystem(tx, async () => {
    const [awarded] = await tx
      .select({
        confirmed: sql<number>`coalesce(sum(${pointTransactions.points}) filter (where ${pointTransactions.entryType} in ('award_confirmed','confirm_pending','appeal_award') or (${pointTransactions.entryType} = 'adjustment')),0)::int`,
        pending: sql<number>`coalesce(sum(${pointTransactions.points}) filter (where ${pointTransactions.entryType} = 'award_pending'),0)::int`,
      })
      .from(pointTransactions)
      .where(and(gte(pointTransactions.createdAt, startOfMonth(now)), lt(pointTransactions.createdAt, eod)));
    const [outstanding] = await tx
      .select({ available: sql<number>`coalesce(sum(${employeeWallets.availablePoints}),0)::int`, reserved: sql<number>`coalesce(sum(${employeeWallets.reservedPoints}),0)::int`, pending: sql<number>`coalesce(sum(${employeeWallets.pendingPoints}),0)::int` })
      .from(employeeWallets);
    const [redemptions] = await tx
      .select({ pending: sql<number>`count(*) filter (where ${redemptionRequests.status} in ('requested','under_review'))::int`, awaitingPayout: sql<number>`count(*) filter (where ${redemptionRequests.status} in ('approved','processing','failed'))::int` })
      .from(redemptionRequests);
    return { awarded, outstanding, redemptions };
  });
  const budget = await monthlyBudgetUsage(tx, now);
  const [esc] = await tx
    .select({ open: sql<number>`count(*) filter (where ${escalations.status} <> 'resolved')::int`, critical: sql<number>`count(*) filter (where ${escalations.status} <> 'resolved' and ${escalations.severity} in ('critical','high'))::int`, clinical: sql<number>`count(*) filter (where ${escalations.status} <> 'resolved' and ${escalations.category} = 'clinical')::int` })
    .from(escalations);
  const attentionList = await listPatients(tx, actor, { teamId: f.teamId, nutritionistId: f.nutritionistId, planId: f.planId, phase: f.phase, followUp: (f.followUp as never) ?? "overdue", limit: 25 }, now);
  const enrollmentTrend = await tx.execute<{ week: string; n: number }>(sql`
    select to_char(date_trunc('week', created_at at time zone 'Asia/Kolkata'), 'YYYY-MM-DD') as week, count(*)::int as n
    from patients where created_at >= ${new Date(now.getTime() - 12 * 7 * 86400_000)} and status <> 'erased'
    group by 1 order by 1`);
  const pv = settings.rewards.paisePerPoint;
  return {
    filters: { from, to },
    patients: p,
    tasks: t,
    onboardingRate: p.onboardCohort ? p.onboardDone / p.onboardCohort : null,
    onboardingSlaRate: p.onboardCohort ? p.onboardWithinSla / p.onboardCohort : null,
    todayCompletionRate: t.dueToday ? t.handledToday / t.dueToday : null,
    renewals,
    workloads,
    performance: perf,
    rewards: {
      monthAwardedPaise: liability.awarded.confirmed * pv,
      monthPendingPaise: liability.awarded.pending * pv,
      outstandingPaise: (liability.outstanding.available + liability.outstanding.reserved) * pv,
      outstandingPendingPaise: liability.outstanding.pending * pv,
      pendingApprovals: liability.redemptions.pending,
      awaitingPayout: liability.redemptions.awaitingPayout,
      budget,
    },
    escalations: esc,
    attentionList,
    enrollmentTrend: enrollmentTrend.rows,
  };
}

/** Operations dashboard additions. */
export async function operationsDashboard(tx: Tx, actor: Actor, now = new Date()) {
  const unassigned = await listPatients(tx, actor, { followUp: "unassigned", limit: 20 }, now);
  const onboardingPending = await tx
    .select({ id: patients.id, code: patients.patientCode, name: patients.fullName, status: patients.onboardingStatus, slaDue: patients.onboardingSlaDueAt, createdAt: patients.createdAt })
    .from(patients)
    .where(and(eq(patients.status, "active"), sql`${patients.onboardingStatus} <> 'completed'`))
    .orderBy(patients.onboardingSlaDueAt)
    .limit(20);
  const [dups] = await tx.select({ c: sql<number>`count(*)::int` }).from(duplicateReviews).where(eq(duplicateReviews.status, "open"));
  const missingConsent = await tx.execute<{ id: string; code: string; name: string }>(sql`
    select p.id, p.patient_code as code, p.full_name as name from patients p
    where p.status = 'active' and not exists (
      select 1 from patient_consents c where c.patient_id = p.id and c.purpose = 'care_data_processing' and c.status = 'granted'
      and c.recorded_at = (select max(c2.recorded_at) from patient_consents c2 where c2.patient_id = p.id and c2.purpose = 'care_data_processing'))
    order by p.created_at desc limit 20`);
  const upcomingConsults = await tx
    .select({ c: consultations, patientName: patients.fullName, patientCode: patients.patientCode, nutritionistName: users.fullName })
    .from(consultations)
    .innerJoin(patients, eq(patients.id, consultations.patientId))
    .leftJoin(users, eq(users.id, consultations.nutritionistId))
    .where(and(eq(consultations.status, "scheduled"), gte(consultations.scheduledAt, now)))
    .orderBy(consultations.scheduledAt)
    .limit(15);
  return { unassigned, onboardingPending, duplicateReviews: dups?.c ?? 0, missingConsent: missingConsent.rows, upcomingConsults };
}

export { isNull };
