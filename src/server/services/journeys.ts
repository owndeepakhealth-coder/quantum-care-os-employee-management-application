import { and, asc, desc, eq, inArray, lte, sql } from "drizzle-orm";
import type { Actor, Tx } from "../db";
import { asSystem } from "../db";
import {
  journeyMilestones,
  journeyTemplates,
  journeyTemplateVersions,
  memberships,
  membershipPlans,
  patientJourneys,
  patients,
  taskActivityLogs,
  tasks,
  type MilestoneDefinition,
  type TemplateDefinition,
} from "../db/schema";
import { getSettings, type Settings } from "../settings";
import { scheduleTaskReminders } from "./reminders";
import { addDaysStr, dateStr, diffDaysStr, todayStr, zoned, DEFAULT_TZ } from "@/lib/time";
import { earliestWorkingSlot, nextWorkingDate, onWorkingDay } from "../workdays";
import { invalid, notFound } from "../errors";
import { audit } from "../audit";

export async function latestPublishedVersion(tx: Tx, templateId: string) {
  const [v] = await tx
    .select()
    .from(journeyTemplateVersions)
    .where(and(eq(journeyTemplateVersions.templateId, templateId), eq(journeyTemplateVersions.status, "published")))
    .orderBy(desc(journeyTemplateVersions.version))
    .limit(1);
  if (!v) throw invalid("The journey template has no published version.");
  return v;
}

export function expandMilestones(def: TemplateDefinition) {
  const out: (MilestoneDefinition & { occurrence: number; dayOffset: number })[] = [];
  for (const ms of def.milestones) {
    if (ms.repeat && ms.repeat.everyDays > 0) {
      let occ = 1;
      for (let d = ms.day; d <= ms.repeat.untilDay; d += ms.repeat.everyDays) {
        out.push({ ...ms, occurrence: occ, dayOffset: d, title: `${ms.title}${occ > 1 || d + ms.repeat.everyDays <= ms.repeat.untilDay ? ` (Day ${d})` : ""}` });
        occ++;
      }
    } else {
      out.push({ ...ms, occurrence: 1, dayOffset: ms.day });
    }
  }
  return out.sort((a, b) => a.dayOffset - b.dayOffset);
}

export function validateTemplateDefinition(def: TemplateDefinition, knownTaskTypes: Set<string>) {
  const errors: string[] = [];
  if (!def.cycleDays || def.cycleDays < 7 || def.cycleDays > 400) errors.push("Cycle length must be between 7 and 400 days.");
  if (!/^\d{2}:\d{2}$/.test(def.defaultTime)) errors.push("Default time must be HH:mm.");
  const keys = new Set<string>();
  for (const ms of def.milestones) {
    if (!ms.key || !/^[a-z0-9_]+$/.test(ms.key)) errors.push(`Milestone key "${ms.key}" must be lowercase letters, digits or underscores.`);
    if (keys.has(ms.key)) errors.push(`Duplicate milestone key "${ms.key}".`);
    keys.add(ms.key);
    if (!knownTaskTypes.has(ms.taskType)) errors.push(`Unknown task type "${ms.taskType}" in milestone "${ms.key}".`);
    if (ms.day < 0 || ms.day > def.cycleDays) errors.push(`Milestone "${ms.key}" day must be within the cycle.`);
    if (ms.repeat && (ms.repeat.everyDays < 1 || ms.repeat.untilDay > def.cycleDays || ms.repeat.untilDay < ms.day)) errors.push(`Milestone "${ms.key}" has an invalid repeat rule.`);
    if (ms.time && !/^\d{2}:\d{2}$/.test(ms.time)) errors.push(`Milestone "${ms.key}" time must be HH:mm.`);
  }
  if (!def.phases?.length) errors.push("At least one phase is required.");
  return errors;
}

export type GenerateJourneyInput = {
  patientId: string;
  membershipId: string | null;
  templateVersionId: string;
  cycleNumber: number;
  startDate: string;
  nutritionistId: string | null;
  operationsUserId: string | null;
  /**
   * "skip" marks milestones dated before today as not applicable. For a first cycle with
   * onboarding steps, a late start instead moves the onboarding week to today (see below).
   */
  pastPolicy?: "keep" | "skip";
};

/**
 * Generates a patient journey and its scheduled tasks. Fully idempotent: journeys
 * are unique per (patient, cycle), milestones per (journey, key, occurrence) and
 * tasks per dedupe key, so re-running never creates duplicates.
 */
export async function generateJourney(tx: Tx, actor: Actor | null, input: GenerateJourneyInput, now = new Date(), settingsIn?: Settings) {
  const settings = settingsIn ?? (await getSettings(tx));
  const tz = settings.org.timezone || DEFAULT_TZ;
  const [version] = await tx.select().from(journeyTemplateVersions).where(eq(journeyTemplateVersions.id, input.templateVersionId));
  if (!version) throw notFound("Journey template version not found.");
  const def = version.definition;
  const endDate = addDaysStr(input.startDate, def.cycleDays);

  const inserted = await tx
    .insert(patientJourneys)
    .values({
      patientId: input.patientId,
      membershipId: input.membershipId,
      templateVersionId: version.id,
      cycleNumber: input.cycleNumber,
      startDate: input.startDate,
      endDate,
      createdBy: actor?.id ?? null,
      createdAt: now,
    })
    .onConflictDoNothing({ target: [patientJourneys.patientId, patientJourneys.cycleNumber] })
    .returning();
  const journey = inserted[0] ?? (await tx.select().from(patientJourneys).where(and(eq(patientJourneys.patientId, input.patientId), eq(patientJourneys.cycleNumber, input.cycleNumber))))[0];

  const today = todayStr(now, tz);
  const expanded = expandMilestones(def);
  const isOnboardingMs = (ms: MilestoneDefinition) => Boolean(ms.onboarding) && input.cycleNumber === 1;

  // Late registration (start date already in the past): the onboarding phase is moved
  // to start today so the patient is onboarded first and nothing is silently skipped.
  // Later-phase activities stay on the membership calendar; those that fall before or
  // inside the moved onboarding week are not needed.
  const late = Math.max(0, diffDaysStr(today, input.startDate));
  const onboardingPhaseEnd = [...def.phases].sort((a, b) => a.startDay - b.startDay)[0]?.endDay ?? 7;
  const rebase = late > 0 && expanded.some(isOnboardingMs);
  const rebasedPhaseEndDate = addDaysStr(today, onboardingPhaseEnd);
  const earliest = earliestWorkingSlot(now, settings);

  type Plan = { dueDate: string; skipReason: string | null; scheduledAt: Date | null };
  const plans = new Map<number, Plan>();
  const place = (date: string, time: string) => {
    const at = zoned(nextWorkingDate(date, settings), time, tz);
    return at < earliest ? earliest : at;
  };
  // Pass 1 — onboarding activities, in order, each on its own working day after the previous step.
  let gateDate: string | null = null;
  let lastOnboardingDay = -1;
  expanded.forEach((ms, i) => {
    if (!isOnboardingMs(ms)) return;
    const dueDate = rebase && ms.dayOffset <= onboardingPhaseEnd ? addDaysStr(today, ms.dayOffset) : addDaysStr(input.startDate, ms.dayOffset);
    const time = ms.time ?? def.defaultTime;
    let at = place(dueDate, time);
    if (gateDate && ms.dayOffset > lastOnboardingDay && dateStr(at, tz) <= gateDate) at = place(addDaysStr(gateDate, 1), time);
    if (!gateDate || dateStr(at, tz) > gateDate) gateDate = dateStr(at, tz);
    lastOnboardingDay = ms.dayOffset;
    plans.set(i, { dueDate, skipReason: null, scheduledAt: at });
  });
  // Pass 2 — everything else, never before the onboarding steps are done.
  expanded.forEach((ms, i) => {
    if (plans.has(i)) return;
    const inOnboardingPhase = rebase && ms.dayOffset <= onboardingPhaseEnd;
    const dueDate = inOnboardingPhase ? addDaysStr(today, ms.dayOffset) : addDaysStr(input.startDate, ms.dayOffset);
    let skipReason: string | null = null;
    if (rebase && !inOnboardingPhase && diffDaysStr(dueDate, rebasedPhaseEndDate) <= 0) {
      skipReason = diffDaysStr(dueDate, today) < 0 ? AUTO_SKIP_REASON : "Falls inside the onboarding week that started late, at registration";
    } else if (input.pastPolicy === "skip" && diffDaysStr(dueDate, today) < 0) {
      skipReason = AUTO_SKIP_REASON;
    }
    let at: Date | null = null;
    if (!skipReason) {
      const time = ms.time ?? def.defaultTime;
      at = place(dueDate, time);
      if (gateDate && dateStr(at, tz) <= gateDate) at = place(addDaysStr(gateDate, 1), time);
    }
    plans.set(i, { dueDate, skipReason, scheduledAt: at });
  });

  let createdTasks = 0;
  for (const [i, ms] of expanded.entries()) {
    const { dueDate, skipReason, scheduledAt } = plans.get(i)!;
    const skip = Boolean(skipReason);
    const [milestone] = await tx
      .insert(journeyMilestones)
      .values({
        journeyId: journey.id,
        patientId: input.patientId,
        key: ms.key,
        occurrence: ms.occurrence,
        title: ms.title,
        phase: ms.phase,
        dayOffset: ms.dayOffset,
        taskType: ms.taskType,
        required: ms.required,
        isOnboarding: isOnboardingMs(ms),
        weight: ms.weight ?? 1,
        dueDate,
        status: skip ? "not_applicable" : "pending",
        statusReason: skipReason,
      })
      .onConflictDoNothing()
      .returning();
    if (!milestone || skip || !scheduledAt) continue;

    const dueAt = onWorkingDay(new Date(scheduledAt.getTime() + (ms.dueWindowHours ?? def.defaultDueWindowHours) * 3600_000), settings);
    const assignee = ms.role === "operations" ? input.operationsUserId : input.nutritionistId;
    const [task] = await tx
      .insert(tasks)
      .values({
        patientId: input.patientId,
        journeyId: journey.id,
        milestoneId: milestone.id,
        taskType: ms.taskType,
        title: ms.title,
        description: ms.description ?? null,
        focus: ms.focus ?? [],
        source: "journey",
        assigneeId: assignee,
        assigneeRole: ms.role,
        phase: ms.phase,
        priority: ms.priority,
        scheduledAt,
        dueAt,
        originalDueAt: dueAt,
        onTimeBasisDueAt: dueAt,
        dedupeKey: `journey:${journey.id}:${ms.key}:${ms.occurrence}`,
        createdBy: actor?.id ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({ target: tasks.dedupeKey })
      .returning();
    if (!task) continue;
    createdTasks++;
    await tx.insert(taskActivityLogs).values({ taskId: task.id, actorId: actor?.id ?? null, action: "created", toStatus: "open", details: { source: "journey", cycle: input.cycleNumber, templateVersion: version.version }, createdAt: now });
    await scheduleTaskReminders(tx, task, settings, now);
  }
  return { journey, createdTasks, version };
}

export type JourneySummary = Awaited<ReturnType<typeof journeySummary>>;

/** Progress = weighted completed applicable milestones / weighted applicable milestones. */
export async function journeySummary(tx: Tx, patientId: string, now = new Date()) {
  const journeys = await tx.select().from(patientJourneys).where(eq(patientJourneys.patientId, patientId)).orderBy(desc(patientJourneys.cycleNumber));
  const journey = journeys.find((j) => j.status === "active") ?? journeys[0];
  if (!journey) return null;
  const [version] = await tx
    .select({ v: journeyTemplateVersions, t: journeyTemplates })
    .from(journeyTemplateVersions)
    .innerJoin(journeyTemplates, eq(journeyTemplates.id, journeyTemplateVersions.templateId))
    .where(eq(journeyTemplateVersions.id, journey.templateVersionId));
  const milestones = await tx.select().from(journeyMilestones).where(eq(journeyMilestones.journeyId, journey.id)).orderBy(asc(journeyMilestones.dayOffset), asc(journeyMilestones.occurrence));
  const milestoneTasks = milestones.length
    ? await tx
        .select({ id: tasks.id, milestoneId: tasks.milestoneId, status: tasks.status, dueAt: tasks.dueAt, scheduledAt: tasks.scheduledAt, completedAt: tasks.completedAt, outcome: tasks.outcome, attemptNumber: tasks.attemptNumber })
        .from(tasks)
        .where(inArray(tasks.milestoneId, milestones.map((m) => m.id)))
        .orderBy(desc(tasks.attemptNumber))
    : [];
  const latestTaskByMilestone = new Map<string, (typeof milestoneTasks)[number]>();
  for (const t of milestoneTasks) if (t.milestoneId && !latestTaskByMilestone.has(t.milestoneId)) latestTaskByMilestone.set(t.milestoneId, t);

  const tz = DEFAULT_TZ;
  const today = todayStr(now, tz);
  const dayNumber = Math.max(0, diffDaysStr(today, journey.startDate));
  const def = version.v.definition;
  const currentPhase = def.phases.find((p) => dayNumber >= p.startDay && dayNumber <= p.endDay) ?? def.phases[def.phases.length - 1];

  let applicable = 0, completed = 0, expected = 0;
  const items = milestones.map((ms) => {
    const t = latestTaskByMilestone.get(ms.id);
    const isOpen = t && ["open", "in_progress"].includes(t.status);
    const overdue = Boolean(isOpen && t!.dueAt < now);
    const state: "completed" | "overdue" | "pending" | "not_applicable" | "unsuccessful" | "escalated" | "upcoming" =
      ms.status === "completed" ? "completed"
      : ms.status === "not_applicable" || ms.status === "cancelled" ? "not_applicable"
      : t?.status === "escalated" ? "escalated"
      : overdue ? "overdue"
      : diffDaysStr(ms.dueDate, today) > 0 ? "upcoming"
      : "pending";
    if (state !== "not_applicable") {
      applicable += ms.weight;
      if (state === "completed") completed += ms.weight;
      if (diffDaysStr(ms.dueDate, today) <= 0) expected += ms.weight;
    }
    return { ...ms, state, taskId: t?.id ?? null, taskStatus: t?.status ?? null, scheduledAt: t?.scheduledAt ?? null, completedTaskAt: t?.completedAt ?? null, attempts: t?.attemptNumber ?? 0 };
  });
  const progress = applicable ? completed / applicable : 0;
  const expectedProgress = applicable ? expected / applicable : 0;
  const next = items.find((i) => ["overdue", "pending", "upcoming", "escalated"].includes(i.state));
  return {
    journey,
    journeys,
    template: version.t,
    version: version.v,
    phases: def.phases,
    currentPhase,
    dayNumber,
    milestones: items,
    progress,
    expectedProgress,
    onTrack: progress + 0.1 >= expectedProgress,
    counts: {
      completed: items.filter((i) => i.state === "completed").length,
      overdue: items.filter((i) => i.state === "overdue").length,
      pending: items.filter((i) => ["pending", "upcoming", "escalated"].includes(i.state)).length,
      notApplicable: items.filter((i) => i.state === "not_applicable").length,
    },
    nextAction: next ?? null,
  };
}

/** Progress for many patients at once (lists & dashboards). */
export async function progressForPatients(tx: Tx, patientIds: string[], now = new Date()) {
  const map = new Map<string, { progress: number; phase: number | null; dayNumber: number; journeyId: string; cycle: number }>();
  if (!patientIds.length) return map;
  const today = todayStr(now);
  const rows = await tx.execute<{ patient_id: string; journey_id: string; cycle_number: number; start_date: string; done: number; applicable: number; phase: number | null }>(sql`
    select j.patient_id, j.id as journey_id, j.cycle_number, j.start_date::text as start_date,
      coalesce(sum(m.weight) filter (where m.status = 'completed'), 0)::float as done,
      coalesce(sum(m.weight) filter (where m.status not in ('not_applicable','cancelled')), 0)::float as applicable,
      (select min(m2.phase) from journey_milestones m2 where m2.journey_id = j.id and m2.status = 'pending') as phase
    from patient_journeys j
    left join journey_milestones m on m.journey_id = j.id
    where j.status = 'active' and j.patient_id in (${sql.join(patientIds.map((id) => sql`${id}::uuid`), sql`, `)})
    group by j.id`);
  for (const r of rows.rows) {
    map.set(r.patient_id, { progress: r.applicable ? r.done / r.applicable : 0, phase: r.phase, dayNumber: Math.max(0, diffDaysStr(today, r.start_date)), journeyId: r.journey_id, cycle: r.cycle_number });
  }
  return map;
}

/**
 * Starts the next cycle of care (repeat the same template, transition to another, or
 * continue with the plan's continuation template). The previous journey is closed and
 * its open tasks are left untouched for staff to finish.
 */
export async function startNextCycle(tx: Tx, actor: Actor | null, patientId: string, opts: { mode: "repeat" | "transition" | "continue"; templateId?: string; startDate?: string }, now = new Date()) {
  const [current] = await tx.select().from(patientJourneys).where(eq(patientJourneys.patientId, patientId)).orderBy(desc(patientJourneys.cycleNumber)).limit(1);
  if (!current) throw notFound("Patient has no journey.");
  const [patient] = await tx.select().from(patients).where(eq(patients.id, patientId));
  if (!patient) throw notFound();
  const [membership] = await tx.select().from(memberships).where(eq(memberships.patientId, patientId)).orderBy(desc(memberships.endDate)).limit(1);
  let templateId: string;
  if (opts.mode === "transition") {
    if (!opts.templateId) throw invalid("Choose a template to transition to.");
    templateId = opts.templateId;
  } else if (opts.mode === "repeat") {
    const [v] = await tx.select({ templateId: journeyTemplateVersions.templateId }).from(journeyTemplateVersions).where(eq(journeyTemplateVersions.id, current.templateVersionId));
    templateId = v.templateId;
  } else {
    const [plan] = membership ? await tx.select().from(membershipPlans).where(eq(membershipPlans.id, membership.planId)) : [];
    templateId = plan?.continuationTemplateId ?? plan?.journeyTemplateId ?? (await tx.select({ t: journeyTemplateVersions.templateId }).from(journeyTemplateVersions).where(eq(journeyTemplateVersions.id, current.templateVersionId)))[0].t;
  }
  const version = await latestPublishedVersion(tx, templateId);
  const startDate = opts.startDate ?? (diffDaysStr(current.endDate, todayStr(now)) > 0 ? current.endDate : todayStr(now));
  await tx.update(patientJourneys).set({ status: "completed", completedAt: now, nextStep: opts.mode }).where(and(eq(patientJourneys.id, current.id), eq(patientJourneys.status, "active")));
  const opsUser = await defaultOperationsUser(tx);
  const res = await generateJourney(tx, actor, {
    patientId,
    membershipId: membership?.id ?? null,
    templateVersionId: version.id,
    cycleNumber: current.cycleNumber + 1,
    startDate,
    nutritionistId: patient.assignedNutritionistId,
    operationsUserId: opsUser,
  }, now);
  await asSystem(tx, () =>
    audit(tx, actor, { action: "journey.next_cycle", entityType: "patient", entityId: patientId, summary: `Started cycle ${current.cycleNumber + 1} (${opts.mode}) using template version ${version.version}` }),
  );
  return res;
}

export async function endJourney(tx: Tx, actor: Actor, patientId: string, reason: string, now = new Date()) {
  const [current] = await tx.select().from(patientJourneys).where(and(eq(patientJourneys.patientId, patientId), eq(patientJourneys.status, "active")));
  if (!current) return;
  await tx.update(patientJourneys).set({ status: "completed", completedAt: now, nextStep: "end" }).where(eq(patientJourneys.id, current.id));
  await audit(tx, actor, { action: "journey.end", entityType: "patient", entityId: patientId, summary: `Journey cycle ${current.cycleNumber} closed without a new cycle: ${reason}` });
}

export async function defaultOperationsUser(tx: Tx): Promise<string | null> {
  const rows = await tx.execute<{ id: string }>(sql`
    select u.id from users u left join employees e on e.user_id = u.id
    where u.role = 'operations' and u.is_active
    order by e.is_operations_lead desc nulls last,
      (select count(*) from tasks t where t.assignee_id = u.id and t.status in ('open','in_progress')) asc
    limit 1`);
  return rows.rows[0]?.id ?? null;
}

/** Scheduler job: auto-continue journeys whose cycle ended while membership is still active. */
export async function continueEndedJourneys(tx: Tx, now = new Date()) {
  const today = todayStr(now);
  const ended = await tx
    .select({ j: patientJourneys, m: memberships })
    .from(patientJourneys)
    .innerJoin(patients, eq(patients.id, patientJourneys.patientId))
    .leftJoin(memberships, eq(memberships.id, patientJourneys.membershipId))
    .where(and(eq(patientJourneys.status, "active"), lte(patientJourneys.endDate, today), eq(patients.status, "active")));
  let started = 0;
  for (const { j, m } of ended) {
    const [latestMembership] = await tx.select().from(memberships).where(and(eq(memberships.patientId, j.patientId), eq(memberships.status, "active"))).orderBy(desc(memberships.endDate)).limit(1);
    const membershipEnd = latestMembership?.endDate ?? m?.endDate;
    if (membershipEnd && diffDaysStr(membershipEnd, today) > 7) {
      await startNextCycle(tx, null, j.patientId, { mode: "continue", startDate: j.endDate }, now);
      started++;
    } else {
      // Membership ending: keep relationship open — journey stays active for the review decision.
      continue;
    }
  }
  return started;
}

export const AUTO_SKIP_REASON = "Dated before the patient was registered in Quantum Care OS";
const RESTORE_WINDOW_DAYS = 30;

/**
 * One-time repair (runs with the scheduler, safe to repeat): before December 2026 a
 * patient registered more than 3 days after their start date had the onboarding steps
 * — including the welcome call — silently marked "not applicable", so staff went
 * straight to later follow-ups. For active patients registered in the last 30 days
 * whose onboarding steps were all skipped that way, the steps are re-opened and
 * scheduled from the next working slot, in order. Staff can still mark a step not
 * applicable (with a reason) if it really happened outside the system.
 */
export async function restoreSkippedOnboarding(tx: Tx, now = new Date()) {
  const affected = await tx.execute<{ journey_id: string }>(sql`
    select distinct m.journey_id
    from journey_milestones m
    join patient_journeys j on j.id = m.journey_id and j.cycle_number = 1
    join patients p on p.id = m.patient_id and p.status = 'active' and p.created_at >= ${new Date(now.getTime() - RESTORE_WINDOW_DAYS * 86400_000)}
    where m.is_onboarding and m.status = 'not_applicable' and m.status_reason = ${AUTO_SKIP_REASON}
      and not exists (select 1 from journey_milestones m2 where m2.journey_id = m.journey_id and m2.is_onboarding and m2.status <> 'not_applicable')`);
  if (!affected.rows.length) return 0;
  const settings = await getSettings(tx);
  const tz = settings.org.timezone || DEFAULT_TZ;
  const { notify } = await import("./notifications");
  let restored = 0;
  for (const { journey_id } of affected.rows) {
    const [journey] = await tx.select().from(patientJourneys).where(eq(patientJourneys.id, journey_id));
    const [patient] = await tx.select().from(patients).where(eq(patients.id, journey.patientId));
    const [version] = await tx.select().from(journeyTemplateVersions).where(eq(journeyTemplateVersions.id, journey.templateVersionId));
    const order = (key: string) => version.definition.milestones.findIndex((x) => x.key === key);
    const steps = (await tx.select().from(journeyMilestones).where(and(eq(journeyMilestones.journeyId, journey_id), eq(journeyMilestones.isOnboarding, true))))
      .sort((a, b) => a.dayOffset - b.dayOffset || order(a.key) - order(b.key));
    const opsUser = await defaultOperationsUser(tx);
    const earliest = earliestWorkingSlot(now, settings);
    let gateDate: string | null = null;
    let lastDay = -1;
    for (const m of steps) {
      const def = version.definition.milestones.find((x) => x.key === m.key);
      const time = def?.time ?? version.definition.defaultTime;
      const placeOn = (date: string) => {
        const at = zoned(nextWorkingDate(date, settings), time, tz);
        return at < earliest ? earliest : at;
      };
      let scheduledAt = placeOn(dateStr(earliest, tz));
      if (gateDate && m.dayOffset > lastDay && dateStr(scheduledAt, tz) <= gateDate) scheduledAt = placeOn(addDaysStr(gateDate, 1));
      if (!gateDate || dateStr(scheduledAt, tz) > gateDate) gateDate = dateStr(scheduledAt, tz);
      lastDay = m.dayOffset;
      const dueAt = onWorkingDay(new Date(scheduledAt.getTime() + (def?.dueWindowHours ?? version.definition.defaultDueWindowHours) * 3600_000), settings);
      await tx.update(journeyMilestones).set({ status: "pending", statusReason: "Re-opened: the onboarding step was missing because the patient was registered after the start date", dueDate: dateStr(scheduledAt, tz) }).where(eq(journeyMilestones.id, m.id));
      const role = def?.role ?? (m.taskType === "admin_onboarding" ? "operations" : "nutritionist");
      const [task] = await tx
        .insert(tasks)
        .values({
          patientId: patient.id, journeyId: journey.id, milestoneId: m.id, taskType: m.taskType, title: m.title, description: def?.description ?? null, focus: def?.focus ?? [],
          source: "journey", assigneeId: role === "operations" ? opsUser : patient.assignedNutritionistId, assigneeRole: role, phase: m.phase, priority: def?.priority ?? "high",
          scheduledAt, dueAt, originalDueAt: dueAt, onTimeBasisDueAt: dueAt, dedupeKey: `journey:${journey.id}:${m.key}:${m.occurrence}`, createdAt: now, updatedAt: now,
        })
        .onConflictDoNothing({ target: tasks.dedupeKey })
        .returning();
      if (!task) continue;
      await tx.insert(taskActivityLogs).values({ taskId: task.id, actorId: null, action: "created", toStatus: "open", details: { source: "journey", reason: "onboarding_restored" }, createdAt: now });
      await scheduleTaskReminders(tx, task, settings, now);
    }
    await tx
      .update(patients)
      .set({ onboardingStatus: "in_progress", onboardingCompletedAt: null, onboardingSlaDueAt: new Date(now.getTime() + settings.sla.onboardingHours * 3600_000), updatedAt: now })
      .where(eq(patients.id, patient.id));
    if (patient.assignedNutritionistId) {
      await notify(tx, { userId: patient.assignedNutritionistId, category: "assignment", title: `Onboarding call added: ${patient.fullName} (${patient.patientCode})`, body: "This patient was registered after their start date and the onboarding steps had been skipped. The welcome call and initial consultation are now in your task list.", previewText: `Onboarding steps added for ${patient.patientCode}.`, link: `/patients/${patient.id}`, patientId: patient.id, dedupeKey: `onboarding_restored:${patient.id}` }, now);
    }
    await audit(tx, null, { action: "patient.onboarding_restored", entityType: "patient", entityId: patient.id, summary: `Re-opened ${steps.length} skipped onboarding step(s) for ${patient.patientCode} (registered after the start date)` });
    restored++;
  }
  return restored;
}
