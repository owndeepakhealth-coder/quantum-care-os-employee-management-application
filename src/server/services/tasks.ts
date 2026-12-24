import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, ne, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { asSystem, type Actor, type Tx } from "../db";
import {
  consultations,
  employees,
  escalations,
  followUpRecords,
  journeyMilestones,
  patientJourneys,
  patients,
  qualityReviews,
  taskActivityLogs,
  tasks,
  taskTypes,
  teams,
  users,
} from "../db/schema";
import { can, requirePermission } from "../auth/permissions";
import { forbidden, invalid, notFound } from "../errors";
import { getSettings, type Settings } from "../settings";
import { audit } from "../audit";
import { sha256Hex } from "../crypto";
import { cancelTaskReminders, scheduleTaskReminders } from "./reminders";
import { addWorkingDays, assertWorkingDay, nowOrNextWorkingSlot, onWorkingDay } from "../workdays";
import { autoResolveEscalations, createEscalation } from "./escalations";
import { notify } from "./notifications";
import { awardOnboarding, confirmPendingForTask, evaluateTaskRewards, rejectPendingForTask, type AwardResult } from "./rewards";
import { endJourney, startNextCycle } from "./journeys";
import { ledTeamIds } from "./assignment";
import { addDaysStr, dateStr, endOfDay, startOfDay, zoned, hhmm, fmtDateTime } from "@/lib/time";

export const OPEN_STATUSES = ["open", "in_progress"] as const;
const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

// ───────────────────────────── Queries ─────────────────────────────
export type TaskScope = "today" | "overdue" | "upcoming7" | "upcoming30" | "open" | "completed" | "verification";

export async function listTasks(
  tx: Tx,
  actor: Actor,
  opts: { scope?: TaskScope; assigneeId?: string | "team" | "all"; patientId?: string; q?: string; limit?: number; taskType?: string },
  now = new Date(),
) {
  const where: SQL[] = [];
  const scope = opts.scope ?? "today";
  const sod = startOfDay(now);
  const eod = endOfDay(now);
  const open = inArray(tasks.status, [...OPEN_STATUSES]);
  if (scope === "today") where.push(open, lte(tasks.scheduledAt, eod)); // includes overdue carry-over
  if (scope === "overdue") where.push(open, lt(tasks.dueAt, now));
  if (scope === "upcoming7") where.push(open, gte(tasks.scheduledAt, sod), lte(tasks.scheduledAt, new Date(eod.getTime() + 7 * 86400_000)));
  if (scope === "upcoming30") where.push(open, gte(tasks.scheduledAt, sod), lte(tasks.scheduledAt, new Date(eod.getTime() + 30 * 86400_000)));
  if (scope === "open") where.push(open);
  if (scope === "completed") where.push(inArray(tasks.status, ["completed", "unsuccessful", "escalated", "not_applicable"]));
  if (scope === "verification") where.push(eq(tasks.verificationStatus, "pending"));

  const who = opts.assigneeId ?? "me";
  if (who === "me") where.push(eq(tasks.assigneeId, actor.id));
  else if (who === "team") {
    const led = await ledTeamIds(tx, actor.id);
    if (!led.length) where.push(eq(tasks.assigneeId, actor.id));
    else where.push(or(eq(tasks.assigneeId, actor.id), sql`${tasks.assigneeId} in (select user_id from employees where team_id in (${sql.join(led.map((id) => sql`${id}::uuid`), sql`, `)}))`)!);
  } else if (who !== "all") where.push(eq(tasks.assigneeId, who));
  if (opts.patientId) where.push(eq(tasks.patientId, opts.patientId));
  if (opts.taskType) where.push(eq(tasks.taskType, opts.taskType));
  if (opts.q) where.push(or(sql`${patients.fullName} ilike ${"%" + opts.q + "%"}`, sql`${patients.patientCode} ilike ${"%" + opts.q + "%"}`, sql`${tasks.title} ilike ${"%" + opts.q + "%"}`)!);
  where.push(ne(patients.status, "erased"));

  const rows = await tx
    .select({
      t: tasks,
      patientName: patients.fullName,
      patientCode: patients.patientCode,
      engagement: patients.engagementStatus,
      typeName: taskTypes.name,
      category: taskTypes.category,
      assigneeName: users.fullName,
      openEscalations: sql<number>`(select count(*)::int from escalations e where e.patient_id = ${tasks.patientId} and e.status <> 'resolved')`,
    })
    .from(tasks)
    .innerJoin(patients, eq(patients.id, tasks.patientId))
    .innerJoin(taskTypes, eq(taskTypes.code, tasks.taskType))
    .leftJoin(users, eq(users.id, tasks.assigneeId))
    .where(and(...where))
    .orderBy(scope === "completed" ? desc(tasks.completedAt) : asc(tasks.dueAt))
    .limit(opts.limit ?? 300);

  const items = rows.map((r) => {
    const isOpen = (OPEN_STATUSES as readonly string[]).includes(r.t.status);
    const overdue = isOpen && r.t.dueAt < now;
    const patientNeedsAttention = r.engagement === "unresponsive" || r.engagement === "at_risk" || r.openEscalations > 0;
    // Urgency: overdue first (longest overdue), then priority, then due time, boosted when the patient needs attention.
    const urgency = (overdue ? 0 : 1000) + PRIORITY_RANK[r.t.priority] * 100 - (patientNeedsAttention ? 50 : 0) + Math.min(99, Math.max(0, (r.t.dueAt.getTime() - now.getTime()) / 3600_000));
    return { ...r.t, patientName: r.patientName, patientCode: r.patientCode, typeName: r.typeName, category: r.category, assigneeName: r.assigneeName, overdue, patientNeedsAttention, engagement: r.engagement, urgency };
  });
  if (scope === "today" || scope === "overdue") items.sort((a, b) => a.urgency - b.urgency);
  return items;
}
export type TaskListItem = Awaited<ReturnType<typeof listTasks>>[number];

export async function getTaskDetail(tx: Tx, actor: Actor, taskId: string) {
  const [row] = await tx
    .select({ t: tasks, p: patients, type: taskTypes, assigneeName: users.fullName })
    .from(tasks)
    .innerJoin(patients, eq(patients.id, tasks.patientId))
    .innerJoin(taskTypes, eq(taskTypes.code, tasks.taskType))
    .leftJoin(users, eq(users.id, tasks.assigneeId))
    .where(eq(tasks.id, taskId));
  if (!row) throw notFound();
  const [record] = await tx.select().from(followUpRecords).where(eq(followUpRecords.taskId, taskId));
  const logs = await tx
    .select({ l: taskActivityLogs, actorName: users.fullName })
    .from(taskActivityLogs)
    .leftJoin(users, eq(users.id, taskActivityLogs.actorId))
    .where(eq(taskActivityLogs.taskId, taskId))
    .orderBy(desc(taskActivityLogs.createdAt));
  const [milestone] = row.t.milestoneId ? await tx.select().from(journeyMilestones).where(eq(journeyMilestones.id, row.t.milestoneId)) : [];
  const [consultation] = await tx.select().from(consultations).where(eq(consultations.taskId, taskId));
  const reviews = await tx.select({ r: qualityReviews, reviewer: users.fullName }).from(qualityReviews).leftJoin(users, eq(users.id, qualityReviews.reviewerId)).where(eq(qualityReviews.taskId, taskId));
  const retries = await tx.select({ id: tasks.id, status: tasks.status, attemptNumber: tasks.attemptNumber, scheduledAt: tasks.scheduledAt }).from(tasks).where(eq(tasks.parentTaskId, taskId));
  const isAssignee = row.t.assigneeId === actor.id;
  return {
    task: row.t,
    patient: { id: row.p.id, fullName: row.p.fullName, patientCode: row.p.patientCode, engagementStatus: row.p.engagementStatus, communicationPrefs: row.p.communicationPrefs, assignedNutritionistId: row.p.assignedNutritionistId },
    type: row.type,
    assigneeName: row.assigneeName,
    record: record ?? null,
    logs: logs.map((l) => ({ ...l.l, actorName: l.actorName ?? "System" })),
    milestone: milestone ?? null,
    consultation: consultation ?? null,
    reviews: reviews.map((r) => ({ ...r.r, reviewerName: r.reviewer })),
    retries,
    permissions: {
      isAssignee,
      canAct: isAssignee || actor.role === "super_admin" || actor.role === "team_leader",
      canVerify: (await can(tx, actor, "tasks.verify")) && row.t.completedBy !== actor.id,
      canReassign: await can(tx, actor, "tasks.reassign"),
      canCancel: await can(tx, actor, "tasks.cancel"),
    },
  };
}

async function loadTaskForUpdate(tx: Tx, taskId: string) {
  const [t] = await tx.select().from(tasks).where(eq(tasks.id, taskId)).for("update");
  if (!t) throw notFound();
  return t;
}

async function assertCanAct(tx: Tx, actor: Actor, t: typeof tasks.$inferSelect, action: string) {
  if (t.assigneeId === actor.id) return;
  if (actor.role === "super_admin") return;
  if (actor.role === "team_leader" && t.assigneeId) {
    const led = await ledTeamIds(tx, actor.id);
    const [e] = await tx.select({ teamId: employees.teamId }).from(employees).where(eq(employees.userId, t.assigneeId));
    if (e?.teamId && led.includes(e.teamId)) return;
  }
  throw forbidden(`Only the assigned employee (or their team leader) can ${action} this task.`);
}

async function log(tx: Tx, taskId: string, actor: Actor | null, action: string, from: string | null, to: string | null, details: Record<string, unknown> | null, now: Date) {
  await tx.insert(taskActivityLogs).values({ taskId, actorId: actor?.id ?? null, action, fromStatus: from, toStatus: to, details, createdAt: now });
}

// ───────────────────────────── Start ─────────────────────────────
export async function startTask(tx: Tx, actor: Actor, taskId: string, now = new Date()) {
  const t = await loadTaskForUpdate(tx, taskId);
  await assertCanAct(tx, actor, t, "start");
  if (t.status !== "open") {
    if (t.status === "in_progress") return t;
    throw invalid(`Task is already ${t.status.replace("_", " ")}.`);
  }
  const [u] = await tx.update(tasks).set({ status: "in_progress", startedAt: now, updatedAt: now }).where(eq(tasks.id, taskId)).returning();
  await log(tx, taskId, actor, "started", "open", "in_progress", null, now);
  return u;
}

// ───────────────────────────── Complete / record outcome ─────────────────────────────
export const outcomeSchema = z
  .object({
    outcome: z.enum(["completed", "patient_unavailable", "patient_declined", "contact_unsuccessful", "rescheduled_by_patient"]),
    contactMethod: z.enum(["phone_call", "whatsapp", "video_call", "in_person", "email", "sms", "internal"]),
    contactAt: z.coerce.date(),
    patientResponded: z.boolean(),
    summary: z.string().trim().min(10, "Write a short summary of what happened").max(5000),
    barriers: z.string().trim().max(3000).optional().default(""),
    actionsAgreed: z.string().trim().max(3000).optional().default(""),
    nextFollowUpAt: z.coerce.date().optional().nullable(),
    scheduleExtraFollowUp: z.boolean().optional().default(false),
    durationMinutes: z.coerce.number().int().min(0).max(600).optional().nullable(),
    evidenceDocumentIds: z.array(z.string().uuid()).max(10).optional().default([]),
    concerningSymptom: z.boolean().optional().default(false),
    concerningSymptomDetails: z.string().trim().max(2000).optional().default(""),
    concernSeverity: z.enum(["high", "critical"]).optional().default("high"),
    /** @deprecated alias of pendingItemsAction: "follow_up" */
    acknowledgeMissing: z.boolean().optional().default(false),
    /**
     * Admin tasks only — what to do with onboarding details that are still missing:
     * schedule ONE follow-up to collect them, or record that the patient doesn't have them.
     */
    pendingItemsAction: z.enum(["follow_up", "not_available"]).optional(),
    journeyNextStep: z.enum(["repeat", "transition", "end", "none"]).optional().default("none"),
    transitionTemplateId: z.string().uuid().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.outcome === "completed" && !v.patientResponded && v.contactMethod !== "internal") {
      ctx.addIssue({ code: "custom", path: ["patientResponded"], message: "A completed contact requires that the patient responded. Use an 'unable to reach' outcome otherwise." });
    }
    if (v.outcome !== "completed" && v.outcome !== "rescheduled_by_patient" && v.patientResponded && v.outcome !== "patient_declined") {
      ctx.addIssue({ code: "custom", path: ["outcome"], message: "If the patient responded, record the session as completed or declined." });
    }
    if (v.concerningSymptom && v.concerningSymptomDetails.length < 5) {
      ctx.addIssue({ code: "custom", path: ["concerningSymptomDetails"], message: "Describe the symptom in the patient's words." });
    }
  });
export type OutcomeInput = z.input<typeof outcomeSchema>;

function completeness(record: { summary: string; barriers?: string | null; actionsAgreed?: string | null; nextFollowUpAt?: Date | null; durationMinutes?: number | null }, minSummary: number) {
  let score = 0;
  if (record.summary.length >= minSummary) score += 40;
  else if (record.summary.length >= minSummary / 2) score += 20;
  if ((record.barriers ?? "").length >= 5) score += 20;
  if ((record.actionsAgreed ?? "").length >= 5) score += 20;
  if (record.nextFollowUpAt) score += 10;
  if (record.durationMinutes) score += 10;
  return score;
}

function fingerprint(text: string) {
  return sha256Hex(text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim());
}

export type CompletionResult = { taskId: string; status: string; onTime: boolean | null; awards: AwardResult[]; flags: string[]; retryTaskId?: string | null; escalationId?: string | null; followUpTaskId?: string | null; markedNotAvailable?: string[]; reviewAlreadyOpen?: boolean };

/** After this many "collect pending onboarding information" rounds, no further automatic tasks are created. */
export const MAX_INFO_COLLECTION_ROUNDS = 3;
const MISSING_ADMIN_PREFIX = (patientId: string) => `missing-admin:${patientId}:`;

/**
 * Records the outcome of a task. A task is never "done" from a button click alone:
 * a validated outcome record is required. Legitimate non-contact outcomes close the
 * task as "unsuccessful" (no penalty, no points) and automatically schedule a retry.
 */
export async function completeTask(tx: Tx, actor: Actor, taskId: string, raw: OutcomeInput, now = new Date()): Promise<CompletionResult> {
  await requirePermission(tx, actor, "tasks.complete");
  const parsed = outcomeSchema.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of parsed.error.issues) fieldErrors[i.path.join(".") || "form"] = i.message;
    throw invalid(parsed.error.issues[0]?.message ?? "Invalid outcome", fieldErrors);
  }
  const input = parsed.data;
  const settings = await getSettings(tx);
  const t = await loadTaskForUpdate(tx, taskId);
  await assertCanAct(tx, actor, t, "complete");
  if (!(OPEN_STATUSES as readonly string[]).includes(t.status)) throw invalid(`This task is already ${t.status.replace("_", " ")} — duplicate completion prevented.`);
  const [type] = await tx.select().from(taskTypes).where(eq(taskTypes.code, t.taskType));
  const [patient] = await tx.select().from(patients).where(eq(patients.id, t.patientId)).for("update");
  if (!patient || patient.status === "erased") throw invalid("Patient record is not active.");

  // ── Timing validation ──
  if (input.contactAt.getTime() > now.getTime() + 5 * 60_000) throw invalid("Contact time cannot be in the future.", { contactAt: "In the future" });
  const earliestAllowed = t.scheduledAt.getTime() - settings.rewards.earlyCompletionWindowHours * 3600_000;
  if (input.outcome === "completed" && now.getTime() < earliestAllowed) {
    throw invalid(`This task is scheduled for ${fmtDateTime(t.scheduledAt)}. It can be completed from ${settings.rewards.earlyCompletionWindowHours}h before that time.`);
  }
  if (input.contactAt.getTime() < t.createdAt.getTime() - 24 * 3600_000) throw invalid("Contact time is before the task was created.", { contactAt: "Too early" });
  const minSummary = input.outcome === "completed" ? type.minSummaryChars : 10;
  if (input.summary.length < minSummary) throw invalid(`The summary for a ${type.name.toLowerCase()} needs at least ${minSummary} characters.`, { summary: `At least ${minSummary} characters` });
  if (input.outcome === "completed" && type.requiresContact && input.contactMethod === "internal") throw invalid("This task requires patient contact — choose how you contacted the patient.", { contactMethod: "Patient contact required" });
  if (input.nextFollowUpAt && input.nextFollowUpAt > now) assertWorkingDay(input.nextFollowUpAt, settings, "nextFollowUpAt");

  // ── Missing onboarding information gate (admin tasks) ──
  // Each round of "collect pending information" ends: either the details were added, staff
  // confirmed they are not available, or ONE follow-up is scheduled (never a second one
  // while another is open, and never more than MAX_INFO_COLLECTION_ROUNDS in total).
  let pendingForFollowUp: string[] = [];
  let markedNotAvailable: string[] = [];
  let infoEscalation: { labels: string[]; rounds: number } | null = null;
  if (input.outcome === "completed" && (t.taskType === "admin_onboarding" || t.taskType === "admin_issue")) {
    const { missingInformation, markInfoNotAvailable, NOT_AVAILABLE_ELIGIBLE } = await import("./patients");
    let missing = (await missingInformation(tx, t.patientId)).filter((m) => m.owner === "operations");
    const action = input.pendingItemsAction ?? (input.acknowledgeMissing ? "follow_up" : undefined);
    if (missing.length && !action) {
      throw invalid(
        `Still pending: ${missing.map((m) => m.label).join(", ")}. Add them to the patient record first, or choose what to do with them: schedule one follow-up, or mark them as not available.`,
        { pendingItemsAction: "Choose what to do with the pending items" },
      );
    }
    if (missing.length && action === "not_available") {
      const keys = await markInfoNotAvailable(tx, actor, t.patientId, missing.map((m) => m.key), `confirmed by ${actor.name} while closing "${t.title}"`, now);
      markedNotAvailable = keys.map((k) => NOT_AVAILABLE_ELIGIBLE[k]);
      missing = missing.filter((m) => !keys.includes(m.key)); // consent can never be waived
    }
    if (missing.length) {
      const [{ rounds }] = await asSystem(tx, () =>
        tx.select({ rounds: sql<number>`count(*)::int` }).from(tasks).where(and(eq(tasks.patientId, t.patientId), sql`${tasks.dedupeKey} like ${MISSING_ADMIN_PREFIX(t.patientId) + "%"}`)),
      );
      if (rounds >= MAX_INFO_COLLECTION_ROUNDS) {
        const keys = await markInfoNotAvailable(tx, actor, t.patientId, missing.map((m) => m.key), `automatically after ${rounds} collection rounds`, now);
        markedNotAvailable = [...markedNotAvailable, ...keys.map((k) => NOT_AVAILABLE_ELIGIBLE[k])];
        missing = missing.filter((m) => !keys.includes(m.key));
        if (missing.length) infoEscalation = { labels: missing.map((m) => m.label), rounds };
      } else {
        pendingForFollowUp = missing.map((m) => m.label);
      }
    }
  }

  // ── Fraud / quality signals (flags send points to review, they never block care) ──
  const flags: string[] = [];
  if (input.outcome === "completed") {
    if (t.startedAt && now.getTime() - t.startedAt.getTime() < settings.fraud.minMinutesStartToComplete * 60_000 && type.category !== "admin") flags.push("completed_very_quickly");
    if (["clinical", "review"].includes(type.category) && input.durationMinutes !== null && input.durationMinutes !== undefined && input.durationMinutes < settings.fraud.minConsultationMinutes) flags.push("short_session_duration");
    if (now.getTime() - input.contactAt.getTime() > settings.fraud.backdatedContactHours * 3600_000) flags.push("backdated_contact_time");
    if (t.rescheduleCount > settings.fraud.maxReschedulesBeforeFlag) flags.push("frequent_reschedules");
    const recent = await tx
      .select({ f: followUpRecords.summaryFingerprint })
      .from(followUpRecords)
      .where(eq(followUpRecords.employeeId, actor.id))
      .orderBy(desc(followUpRecords.createdAt))
      .limit(settings.fraud.duplicateSummaryLookback);
    if (recent.some((r) => r.f === fingerprint(input.summary))) flags.push("duplicate_summary_text");
    const [burst] = await tx
      .select({ c: sql<number>`count(*)::int` })
      .from(tasks)
      .where(and(eq(tasks.completedBy, actor.id), gte(tasks.completedAt, new Date(now.getTime() - settings.fraud.burstWindowMinutes * 60_000))));
    if ((burst?.c ?? 0) >= settings.fraud.burstMaxCompletions) flags.push("burst_of_completions");
  }

  const successful = input.outcome === "completed";
  const unreachableCount = patient.consecutiveUnreachable + 1;
  const onTime = now.getTime() <= t.onTimeBasisDueAt.getTime() + settings.rewards.onTimeGraceMinutes * 60_000;
  const newStatus = successful ? "completed" : "unsuccessful";
  const score = completeness({ ...input, nextFollowUpAt: input.nextFollowUpAt ?? null, durationMinutes: input.durationMinutes ?? null }, type.minSummaryChars);

  await tx.insert(followUpRecords).values({
    taskId,
    patientId: t.patientId,
    employeeId: actor.id,
    outcome: input.outcome,
    contactMethod: input.contactMethod,
    contactAt: input.contactAt,
    patientResponded: input.patientResponded,
    summary: input.summary,
    barriers: input.barriers || null,
    actionsAgreed: input.actionsAgreed || null,
    nextFollowUpAt: input.nextFollowUpAt ?? null,
    durationMinutes: input.durationMinutes ?? null,
    evidenceDocumentIds: input.evidenceDocumentIds,
    completenessScore: score,
    summaryFingerprint: fingerprint(input.summary),
    createdAt: now,
  });
  await tx
    .update(tasks)
    .set({ status: newStatus, completedAt: now, completedBy: actor.id, onTime, outcome: input.outcome, qualityFlags: flags, startedAt: t.startedAt ?? now, updatedAt: now })
    .where(eq(tasks.id, taskId));
  await cancelTaskReminders(tx, taskId);
  await log(tx, taskId, actor, successful ? "completed" : "unable_to_reach", t.status, newStatus, { outcome: input.outcome, onTime, flags, completeness: score }, now);

  // ── Patient engagement ──
  if (input.patientResponded) {
    await tx.update(patients).set({ lastContactAt: input.contactAt, engagementStatus: "engaged", consecutiveUnreachable: 0, updatedAt: now }).where(eq(patients.id, t.patientId));
  } else if (input.outcome === "contact_unsuccessful" || input.outcome === "patient_unavailable") {
    const n = unreachableCount;
    await tx.update(patients).set({ consecutiveUnreachable: n, engagementStatus: n >= settings.sla.maxUnreachableAttempts ? "unresponsive" : n >= 2 ? "at_risk" : patient.engagementStatus, updatedAt: now }).where(eq(patients.id, t.patientId));
  }

  // ── Milestone & consultation ──
  if (t.milestoneId && successful) {
    await tx.update(journeyMilestones).set({ status: "completed", completedAt: now }).where(eq(journeyMilestones.id, t.milestoneId));
  }
  await tx.update(consultations).set({ status: successful ? "completed" : "no_show" }).where(and(eq(consultations.taskId, taskId), eq(consultations.status, "scheduled")));

  // ── Retry after unsuccessful contact ──
  let retryTaskId: string | null = null;
  let escalationId: string | null = null;
  let reviewAlreadyOpen = false;
  if (!successful) {
    const unreachable = input.outcome === "contact_unsuccessful" || input.outcome === "patient_unavailable";
    const attempts = t.attemptNumber;
    const max = settings.sla.maxUnreachableAttempts;
    // One outreach review per unreachable streak: while a review is open for this patient,
    // further unsuccessful attempts don't create more reviews or escalations.
    const [openReview] = unreachable && unreachableCount >= max
      ? await asSystem(tx, () =>
          tx
            .select({ id: escalations.id })
            .from(escalations)
            .where(and(eq(escalations.patientId, t.patientId), eq(escalations.type, "repeated_unreachable"), inArray(escalations.status, ["open", "acknowledged", "in_progress"])))
            .limit(1),
        )
      : [];
    const [openReviewTask] = unreachable && unreachableCount >= max && !openReview
      ? await asSystem(tx, () =>
          tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.patientId, t.patientId), eq(tasks.taskType, "outreach_review"), inArray(tasks.status, [...OPEN_STATUSES]))).limit(1),
        )
      : [];
    if (unreachable && unreachableCount >= max && (openReview || openReviewTask)) {
      reviewAlreadyOpen = true;
      escalationId = openReview?.id ?? null;
      await log(tx, taskId, actor, "note", newStatus, newStatus, { reason: "Outreach review already open for this patient — no duplicate review created" }, now);
    } else if (unreachable && unreachableCount >= max) {
      const e = await createEscalation(tx, {
        type: "repeated_unreachable",
        severity: "medium",
        ruleCode: "repeated_unreachable",
        notifyRole: "team_leader",
        patientId: t.patientId,
        taskId,
        reason: `${patient.fullName} (${patient.patientCode}) could not be reached after ${unreachableCount} consecutive documented attempts (latest: "${t.title}"). A documented outreach review is required.`,
        dedupeKey: `repeated_unreachable:${taskId}`,
        createdBy: actor.id,
      }, now);
      escalationId = e?.id ?? null;
      if (e?.ownerId) {
        const reviewAt = nowOrNextWorkingSlot(now, settings);
        const reviewDue = addWorkingDays(reviewAt, 1, settings);
        const [rt] = await tx.insert(tasks).values({
          patientId: t.patientId, journeyId: t.journeyId, taskType: "outreach_review", title: `Outreach review: ${patient.fullName}`,
          description: `Patient unreachable after ${unreachableCount} consecutive attempts. Review outreach history, alternative contact channels and next steps. The original task's retry continues once a plan is agreed.`,
          source: "system", assigneeId: e.ownerId, assigneeRole: "team_leader", phase: t.phase, priority: "high",
          scheduledAt: reviewAt, dueAt: reviewDue, originalDueAt: reviewDue, onTimeBasisDueAt: reviewDue,
          pointsEligible: false, dedupeKey: `outreach:${taskId}`, parentTaskId: taskId, createdAt: now, updatedAt: now,
        }).onConflictDoNothing().returning();
        if (rt) await scheduleTaskReminders(tx, rt, settings, now);
      }
    } else if (input.outcome !== "patient_declined") {
      const retryAt = input.nextFollowUpAt && input.nextFollowUpAt > now ? input.nextFollowUpAt : nextContactSlot(now, settings, t.scheduledAt);
      const window = t.dueAt.getTime() - t.scheduledAt.getTime();
      const retryDue = onWorkingDay(new Date(retryAt.getTime() + Math.max(window, 4 * 3600_000)), settings);
      // If the unsuccessful attempt itself was late, the retry inherits the original deadline for points.
      const basis = onTime ? retryDue : t.onTimeBasisDueAt;
      const [rt] = await tx.insert(tasks).values({
        patientId: t.patientId, journeyId: t.journeyId, milestoneId: t.milestoneId, taskType: t.taskType,
        title: `${t.title.replace(/^Retry \(attempt \d+\): /, "")}`.replace(/^/, `Retry (attempt ${attempts + 1}): `),
        description: t.description, focus: t.focus, source: "system", assigneeId: t.assigneeId, assigneeRole: t.assigneeRole, phase: t.phase,
        priority: attempts + 1 >= max ? "high" : t.priority, scheduledAt: retryAt, dueAt: retryDue, originalDueAt: retryDue, onTimeBasisDueAt: basis,
        pointsEligible: t.pointsEligible, parentTaskId: taskId, attemptNumber: attempts + 1,
        dedupeKey: `retry:${t.milestoneId ?? t.id}:${attempts + 1}`, createdAt: now, updatedAt: now,
      }).onConflictDoNothing().returning();
      if (rt) {
        retryTaskId = rt.id;
        await scheduleTaskReminders(tx, rt, settings, now);
        await log(tx, rt.id, null, "created", null, "open", { reason: `Automatic retry after: ${input.outcome.replace(/_/g, " ")}`, parentTaskId: taskId }, now);
      }
    }
  }

  // ── Optional extra follow-up agreed with the patient (not point-eligible) ──
  if (successful && input.scheduleExtraFollowUp && input.nextFollowUpAt && input.nextFollowUpAt > now) {
    const due = onWorkingDay(new Date(input.nextFollowUpAt.getTime() + 8 * 3600_000), settings);
    const [ad] = await tx.insert(tasks).values({
      patientId: t.patientId, journeyId: t.journeyId, taskType: "adhoc_followup", title: "Agreed follow-up", description: input.actionsAgreed || null,
      source: "adhoc", assigneeId: actor.id, assigneeRole: t.assigneeRole, phase: t.phase, priority: "normal",
      scheduledAt: input.nextFollowUpAt, dueAt: due, originalDueAt: due, onTimeBasisDueAt: due, pointsEligible: false,
      parentTaskId: taskId, dedupeKey: `agreed:${taskId}`, createdBy: actor.id, createdAt: now, updatedAt: now,
    }).onConflictDoNothing().returning();
    if (ad) await scheduleTaskReminders(tx, ad, settings, now);
  }

  // ── Pending admin items → at most ONE open follow-up admin task per patient ──
  let followUpTaskId: string | null = null;
  if (pendingForFollowUp.length) {
    const [alreadyOpen] = await asSystem(tx, () =>
      tx
        .select({ id: tasks.id })
        .from(tasks)
        .where(and(eq(tasks.patientId, t.patientId), ne(tasks.id, taskId), inArray(tasks.status, [...OPEN_STATUSES]), sql`${tasks.dedupeKey} like ${MISSING_ADMIN_PREFIX(t.patientId) + "%"}`))
        .limit(1),
    );
    if (alreadyOpen) {
      followUpTaskId = alreadyOpen.id;
    } else {
      const followUpAt = addWorkingDays(now, 1, settings);
      const due = addWorkingDays(followUpAt, 1, settings);
      const [ai] = await tx.insert(tasks).values({
        patientId: t.patientId, journeyId: t.journeyId, taskType: "admin_issue", title: "Collect pending onboarding information",
        description: `Pending: ${pendingForFollowUp.join(", ")}`, focus: pendingForFollowUp, source: "system", assigneeId: t.assigneeId, assigneeRole: "operations",
        phase: 1, priority: "normal", scheduledAt: followUpAt, dueAt: due, originalDueAt: due, onTimeBasisDueAt: due,
        parentTaskId: taskId, dedupeKey: `${MISSING_ADMIN_PREFIX(t.patientId)}${now.getTime()}`, createdAt: now, updatedAt: now,
      }).onConflictDoNothing().returning();
      if (ai) {
        followUpTaskId = ai.id;
        await scheduleTaskReminders(tx, ai, settings, now);
      }
    }
  }
  if (infoEscalation) {
    // Consent can't be waived: hand it to the operations lead instead of looping tasks.
    await createEscalation(tx, {
      type: "onboarding_info_pending",
      severity: "medium",
      ruleCode: "onboarding_info_pending",
      notifyRole: "operations_lead",
      patientId: t.patientId,
      taskId,
      reason: `${patient.fullName} (${patient.patientCode}): ${infoEscalation.labels.join(", ")} still pending after ${infoEscalation.rounds} collection rounds. No further automatic tasks will be created — please follow up personally.`,
      dedupeKey: `onboarding_info_pending:${t.patientId}`,
      createdBy: actor.id,
    }, now);
  }

  // ── Work finished → escalations about it being late are no longer needed ──
  if (successful) {
    const relatedTaskIds = t.milestoneId
      ? (await asSystem(tx, () => tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.milestoneId, t.milestoneId!)))).map((r) => r.id)
      : [taskId];
    await autoResolveEscalations(tx, actor, { patientId: t.patientId, types: ["followup_missed", "onboarding_overdue"], taskIds: relatedTaskIds }, `The task "${t.title}" was completed by ${actor.name} on ${fmtDateTime(now)}.`, now);
  }

  // ── Documented outreach review closes the unreachable streak ──
  if (successful && t.taskType === "outreach_review") {
    await tx
      .update(patients)
      .set({ consecutiveUnreachable: 0, engagementStatus: patient.engagementStatus === "unresponsive" ? "at_risk" : patient.engagementStatus, updatedAt: now })
      .where(eq(patients.id, t.patientId));
    await autoResolveEscalations(tx, actor, { patientId: t.patientId, types: ["repeated_unreachable"] }, `Outreach review documented by ${actor.name}: ${input.summary.slice(0, 500)}`, now);
    // Resume the journey contact that was paused for the review (once, if still needed).
    const [parent] = t.parentTaskId ? await asSystem(tx, () => tx.select().from(tasks).where(eq(tasks.id, t.parentTaskId!))) : [];
    if (parent?.milestoneId) {
      const [ms] = await asSystem(tx, () => tx.select({ status: journeyMilestones.status }).from(journeyMilestones).where(eq(journeyMilestones.id, parent.milestoneId!)));
      const [openForMilestone] = await asSystem(tx, () =>
        tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.milestoneId, parent.milestoneId!), inArray(tasks.status, [...OPEN_STATUSES]))).limit(1),
      );
      if (ms?.status === "pending" && !openForMilestone) {
        const attempt = parent.attemptNumber + 1;
        const retryAt = input.nextFollowUpAt && input.nextFollowUpAt > now ? input.nextFollowUpAt : nextContactSlot(now, settings, parent.scheduledAt);
        const retryDue = onWorkingDay(new Date(retryAt.getTime() + Math.max(parent.dueAt.getTime() - parent.scheduledAt.getTime(), 4 * 3600_000)), settings);
        const [rt] = await tx.insert(tasks).values({
          patientId: parent.patientId, journeyId: parent.journeyId, milestoneId: parent.milestoneId, taskType: parent.taskType,
          title: `Retry (attempt ${attempt}): ${parent.title.replace(/^Retry \(attempt \d+\): /, "")}`,
          description: parent.description, focus: parent.focus, source: "system", assigneeId: parent.assigneeId, assigneeRole: parent.assigneeRole, phase: parent.phase,
          priority: "high", scheduledAt: retryAt, dueAt: retryDue, originalDueAt: retryDue, onTimeBasisDueAt: retryDue,
          pointsEligible: parent.pointsEligible, parentTaskId: parent.id, attemptNumber: attempt,
          dedupeKey: `retry:${parent.milestoneId}:${attempt}`, createdAt: now, updatedAt: now,
        }).onConflictDoNothing().returning();
        if (rt) {
          retryTaskId = rt.id;
          await scheduleTaskReminders(tx, rt, settings, now);
          await log(tx, rt.id, null, "created", null, "open", { reason: "Contact resumed after documented outreach review", parentTaskId: parent.id, reviewTaskId: taskId }, now);
        }
      }
    }
  }

  // ── Clinical concern → clinician escalation following the approved protocol ──
  if (input.concerningSymptom) {
    const e = await createEscalation(tx, {
      type: "clinical_concern",
      category: "clinical",
      severity: input.concernSeverity,
      ruleCode: "clinical_concern",
      notifyRole: "clinician",
      patientId: t.patientId,
      taskId,
      reason: `Patient-reported concern recorded by ${actor.name}: "${input.concerningSymptomDetails}"`,
      protocolSteps: settings.clinical.escalationProtocol,
      dedupeKey: `clinical_concern:${taskId}`,
      createdBy: actor.id,
    }, now);
    escalationId = escalationId ?? e?.id ?? null;
  }

  // ── Rewards ──
  const [updated] = await tx.select().from(tasks).where(eq(tasks.id, taskId));
  const awards = await evaluateTaskRewards(tx, { task: updated, outcome: input.outcome, completenessScore: score, flags, settings, now });
  const pendingReview = awards.some((a) => a.status === "pending");
  if (pendingReview) await tx.update(tasks).set({ verificationStatus: "pending" }).where(eq(tasks.id, taskId));

  // ── Onboarding completion ──
  await updateOnboardingStatus(tx, t.patientId, settings, now);

  // ── Journey next step at the comprehensive review ──
  if (successful && t.taskType === "membership_review" && input.journeyNextStep !== "none") {
    if (!(await can(tx, actor, "journeys.manage")) && actor.role !== "nutritionist") throw forbidden("You cannot change the journey.");
    if (input.journeyNextStep === "end") await endJourney(tx, actor, t.patientId, "Decided at comprehensive review", now);
    else await startNextCycle(tx, actor, t.patientId, { mode: input.journeyNextStep, templateId: input.transitionTemplateId }, now);
  }

  await audit(tx, actor, {
    action: successful ? "task.complete" : "task.unsuccessful",
    entityType: "task",
    entityId: taskId,
    summary: `${successful ? "Completed" : "Recorded unsuccessful contact for"} "${t.title}" (${patient.patientCode})${onTime ? "" : " after due time"}`,
    after: { outcome: input.outcome, onTime, flags, awards: awards.map((a) => ({ rule: a.ruleCode, status: a.status, points: a.points })) },
  });
  return { taskId, status: newStatus, onTime, awards, flags, retryTaskId, escalationId, followUpTaskId, markedNotAvailable, reviewAlreadyOpen };
}

function nextContactSlot(now: Date, settings: Settings, original: Date) {
  const day = addDaysStr(dateStr(now), Math.max(1, Math.round(settings.sla.retryAfterHours / 24)));
  return onWorkingDay(zoned(day, hhmm(original), settings.org.timezone), settings);
}

export async function updateOnboardingStatus(tx: Tx, patientId: string, settings: Settings, now = new Date()) {
  const [p] = await tx.select().from(patients).where(eq(patients.id, patientId));
  if (!p || p.onboardingStatus === "completed") return;
  const rows = await tx
    .select({ status: journeyMilestones.status })
    .from(journeyMilestones)
    .innerJoin(patientJourneys, eq(patientJourneys.id, journeyMilestones.journeyId))
    .where(and(eq(journeyMilestones.patientId, patientId), eq(journeyMilestones.isOnboarding, true), eq(patientJourneys.cycleNumber, 1)));
  if (!rows.length) return;
  const done = rows.filter((r) => r.status === "completed" || r.status === "not_applicable").length;
  if (done === rows.length) {
    await tx.update(patients).set({ onboardingStatus: "completed", onboardingCompletedAt: now, updatedAt: now }).where(eq(patients.id, patientId));
    const withinSla = p.onboardingSlaDueAt ? now <= p.onboardingSlaDueAt : false;
    if (withinSla && p.assignedNutritionistId) await awardOnboarding(tx, { patientId, employeeId: p.assignedNutritionistId, patientCode: p.patientCode, settings, now });
    await asSystem(tx, () => audit(tx, null, { action: "patient.onboarding_complete", entityType: "patient", entityId: patientId, summary: `Onboarding completed ${withinSla ? "within" : "after"} SLA for ${p.patientCode}` }));
    await autoResolveEscalations(tx, null, { patientId, types: ["onboarding_overdue"] }, `Onboarding was completed on ${fmtDateTime(now)}.`, now);
  } else if (done > 0 && p.onboardingStatus === "pending") {
    await tx.update(patients).set({ onboardingStatus: "in_progress", updatedAt: now }).where(eq(patients.id, patientId));
  }
}

// ───────────────────────────── Reschedule ─────────────────────────────
export const rescheduleSchema = z.object({
  scheduledAt: z.coerce.date(),
  reasonCategory: z.enum(["patient_request", "clinical_reason", "employee_unavailable", "other"]),
  note: z.string().trim().min(5, "Explain the reason for rescheduling").max(1000),
});

/**
 * Reschedules a task. Only patient- or clinically-driven reschedules move the
 * on-time deadline used for points — an employee cannot "reset the clock" on a task.
 */
export async function rescheduleTask(tx: Tx, actor: Actor, taskId: string, raw: z.input<typeof rescheduleSchema>, now = new Date()) {
  const input = rescheduleSchema.parse(raw);
  const t = await loadTaskForUpdate(tx, taskId);
  await assertCanAct(tx, actor, t, "reschedule");
  await applyReschedule(tx, actor, t, input, now);
}

/** Internal: callers must have authorised the change. */
async function applyReschedule(tx: Tx, actor: Actor, t: typeof tasks.$inferSelect, input: z.output<typeof rescheduleSchema>, now: Date) {
  const settings = await getSettings(tx);
  const taskId = t.id;
  if (!(OPEN_STATUSES as readonly string[]).includes(t.status)) throw invalid("Only open tasks can be rescheduled.");
  if (input.scheduledAt.getTime() < now.getTime() - 60_000) throw invalid("Choose a future date and time.", { scheduledAt: "Must be in the future" });
  if (input.scheduledAt.getTime() > t.originalDueAt.getTime() + 14 * 86400_000) throw invalid("Tasks can be moved at most 14 days beyond their original due date. Escalate instead.", { scheduledAt: "Too far" });
  assertWorkingDay(input.scheduledAt, settings);
  const window = Math.max(t.dueAt.getTime() - t.scheduledAt.getTime(), 2 * 3600_000);
  const dueAt = onWorkingDay(new Date(input.scheduledAt.getTime() + window), settings);
  const movesBasis = input.reasonCategory === "patient_request" || input.reasonCategory === "clinical_reason";
  await tx
    .update(tasks)
    .set({ scheduledAt: input.scheduledAt, dueAt, onTimeBasisDueAt: movesBasis ? dueAt : t.onTimeBasisDueAt, rescheduleCount: t.rescheduleCount + 1, updatedAt: now })
    .where(eq(tasks.id, taskId));
  await cancelTaskReminders(tx, taskId);
  await scheduleTaskReminders(tx, { id: taskId, scheduledAt: input.scheduledAt, dueAt, milestoneId: t.milestoneId }, settings, now);
  await tx.update(consultations).set({ scheduledAt: input.scheduledAt }).where(and(eq(consultations.taskId, taskId), eq(consultations.status, "scheduled")));
  await log(tx, taskId, actor, "rescheduled", t.status, t.status, { from: t.scheduledAt, to: input.scheduledAt, reason: input.reasonCategory, note: input.note, movesOnTimeBasis: movesBasis }, now);
  await audit(tx, actor, { action: "task.reschedule", entityType: "task", entityId: taskId, summary: `Rescheduled "${t.title}" to ${fmtDateTime(input.scheduledAt)} (${input.reasonCategory.replace(/_/g, " ")})`, before: { scheduledAt: t.scheduledAt, dueAt: t.dueAt }, after: { scheduledAt: input.scheduledAt, dueAt } });
}

// ───────────────────────────── Escalate ─────────────────────────────
export const escalateSchema = z.object({
  reason: z.string().trim().min(10, "Describe why this needs escalation").max(2000),
  severity: z.enum(["low", "medium", "high", "critical"]),
  clinical: z.boolean().default(false),
});

/** Staff escalation: closes the task as "escalated" (handled, never counted as missed). */
export async function escalateTask(tx: Tx, actor: Actor, taskId: string, raw: z.input<typeof escalateSchema>, now = new Date()) {
  const input = escalateSchema.parse(raw);
  const settings = await getSettings(tx);
  const t = await loadTaskForUpdate(tx, taskId);
  await assertCanAct(tx, actor, t, "escalate");
  if (!(OPEN_STATUSES as readonly string[]).includes(t.status)) throw invalid("Only open tasks can be escalated.");
  const [p] = await tx.select().from(patients).where(eq(patients.id, t.patientId));
  const e = await createEscalation(tx, {
    type: input.clinical ? "clinical_concern" : "task_escalated",
    category: input.clinical ? "clinical" : "operational",
    severity: input.severity,
    notifyRole: input.clinical ? "clinician" : "team_leader",
    patientId: t.patientId,
    taskId,
    reason: `${actor.name} escalated "${t.title}" for ${p.fullName} (${p.patientCode}): ${input.reason}`,
    protocolSteps: input.clinical ? settings.clinical.escalationProtocol : [],
    dedupeKey: `task_escalated:${taskId}`,
    createdBy: actor.id,
  }, now);
  await tx.update(tasks).set({ status: "escalated", completedAt: now, completedBy: actor.id, onTime: now <= t.onTimeBasisDueAt, updatedAt: now }).where(eq(tasks.id, taskId));
  await cancelTaskReminders(tx, taskId);
  await log(tx, taskId, actor, "escalated", t.status, "escalated", { escalationId: e?.id, severity: input.severity, clinical: input.clinical }, now);
  await audit(tx, actor, { action: "task.escalate", entityType: "task", entityId: taskId, summary: `Escalated "${t.title}" (${p.patientCode}) — ${input.severity}` });
  return e;
}

// ───────────────────────────── Reassign / cancel / N/A ─────────────────────────────
export async function reassignTask(tx: Tx, actor: Actor, taskId: string, assigneeId: string, reason: string, now = new Date()) {
  await requirePermission(tx, actor, "tasks.reassign");
  if (reason.trim().length < 5) throw invalid("Give a reason for reassigning.");
  const t = await loadTaskForUpdate(tx, taskId);
  if (!(OPEN_STATUSES as readonly string[]).includes(t.status)) throw invalid("Only open tasks can be reassigned.");
  const [target] = await tx.select({ u: users, e: employees }).from(users).innerJoin(employees, eq(employees.userId, users.id)).where(eq(users.id, assigneeId));
  if (!target?.u.isActive) throw invalid("Choose an active employee.");
  if (t.assigneeRole === "operations" ? target.u.role !== "operations" && target.u.role !== "super_admin" : !["nutritionist", "team_leader"].includes(target.u.role)) {
    throw invalid("The new assignee does not have the right role for this task.");
  }
  if (actor.role === "team_leader") {
    const led = await ledTeamIds(tx, actor.id);
    const [cur] = t.assigneeId ? await tx.select({ teamId: employees.teamId }).from(employees).where(eq(employees.userId, t.assigneeId)) : [];
    if (!target.e.teamId || !led.includes(target.e.teamId) || (cur?.teamId && !led.includes(cur.teamId))) throw forbidden("Team leaders can only reassign tasks within their own team.");
  }
  await tx.update(tasks).set({ assigneeId, updatedAt: now }).where(eq(tasks.id, taskId));
  await log(tx, taskId, actor, "reassigned", t.status, t.status, { from: t.assigneeId, to: assigneeId, reason }, now);
  const [p] = await tx.select({ code: patients.patientCode, name: patients.fullName }).from(patients).where(eq(patients.id, t.patientId));
  await notify(tx, { userId: assigneeId, category: "assignment", title: `Task assigned to you: ${t.title} — ${p.name} (${p.code})`, body: `Reason: ${reason}`, previewText: `A task for ${p.code} was assigned to you.`, link: `/tasks/${taskId}`, taskId, patientId: t.patientId, dedupeKey: `task-assign:${taskId}:${assigneeId}:${now.getTime()}` }, now);
  await audit(tx, actor, { action: "task.reassign", entityType: "task", entityId: taskId, summary: `Reassigned "${t.title}" to ${target.u.fullName}`, before: { assigneeId: t.assigneeId }, after: { assigneeId, reason } });
}

export async function cancelTask(tx: Tx, actor: Actor, taskId: string, reason: string, now = new Date()) {
  await requirePermission(tx, actor, "tasks.cancel");
  if (reason.trim().length < 10) throw invalid("A documented reason (10+ characters) is required to cancel a task.");
  const t = await loadTaskForUpdate(tx, taskId);
  if (!(OPEN_STATUSES as readonly string[]).includes(t.status)) throw invalid("Only open tasks can be cancelled.");
  await tx.update(tasks).set({ status: "cancelled", updatedAt: now, pointsEligible: false }).where(eq(tasks.id, taskId));
  if (t.milestoneId) await tx.update(journeyMilestones).set({ status: "cancelled", statusReason: reason }).where(eq(journeyMilestones.id, t.milestoneId));
  await cancelTaskReminders(tx, taskId);
  await log(tx, taskId, actor, "cancelled", t.status, "cancelled", { reason }, now);
  await audit(tx, actor, { action: "task.cancel", entityType: "task", entityId: taskId, summary: `Cancelled "${t.title}": ${reason}` });
}

/** Optional milestones (e.g. lab review "when clinically indicated") can be marked not applicable. */
export async function markNotApplicable(tx: Tx, actor: Actor, taskId: string, reason: string, now = new Date()) {
  if (reason.trim().length < 10) throw invalid("Explain why this activity is not applicable (10+ characters).");
  const t = await loadTaskForUpdate(tx, taskId);
  await assertCanAct(tx, actor, t, "update");
  if (!(OPEN_STATUSES as readonly string[]).includes(t.status)) throw invalid("Only open tasks can be marked not applicable.");
  const [ms] = t.milestoneId ? await tx.select().from(journeyMilestones).where(eq(journeyMilestones.id, t.milestoneId)) : [];
  if (ms?.required && actor.role !== "super_admin" && actor.role !== "team_leader") throw forbidden("Required milestones can only be marked not applicable by a team leader or Super Admin.");
  await tx.update(tasks).set({ status: "not_applicable", completedAt: now, completedBy: actor.id, pointsEligible: false, updatedAt: now }).where(eq(tasks.id, taskId));
  if (ms) await tx.update(journeyMilestones).set({ status: "not_applicable", statusReason: reason }).where(eq(journeyMilestones.id, ms.id));
  await cancelTaskReminders(tx, taskId);
  await log(tx, taskId, actor, "not_applicable", t.status, "not_applicable", { reason }, now);
  await audit(tx, actor, { action: "task.not_applicable", entityType: "task", entityId: taskId, summary: `Marked "${t.title}" not applicable: ${reason}` });
  await updateOnboardingStatus(tx, t.patientId, await getSettings(tx), now);
}

// ───────────────────────────── Ad-hoc tasks & consultations ─────────────────────────────
export const adhocSchema = z.object({
  patientId: z.string().uuid(),
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().max(2000).optional(),
  scheduledAt: z.coerce.date(),
  assigneeId: z.string().uuid().optional(),
  priority: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
});

export async function createAdhocTask(tx: Tx, actor: Actor, raw: z.input<typeof adhocSchema>, now = new Date()) {
  await requirePermission(tx, actor, "tasks.create_adhoc");
  const input = adhocSchema.parse(raw);
  const settings = await getSettings(tx);
  const [p] = await tx.select().from(patients).where(eq(patients.id, input.patientId));
  if (!p) throw notFound();
  if (input.scheduledAt < new Date(now.getTime() - 60_000)) throw invalid("Choose a future time.", { scheduledAt: "Must be in the future" });
  assertWorkingDay(input.scheduledAt, settings);
  const assigneeId = input.assigneeId ?? actor.id;
  if (assigneeId !== actor.id && actor.role !== "super_admin" && actor.role !== "team_leader") throw forbidden("You can only create ad-hoc tasks for yourself.");
  const due = onWorkingDay(new Date(input.scheduledAt.getTime() + 8 * 3600_000), settings);
  const [t] = await tx.insert(tasks).values({
    patientId: p.id, taskType: "adhoc_followup", title: input.title, description: input.description ?? null, source: "adhoc",
    assigneeId, assigneeRole: "nutritionist", priority: input.priority, scheduledAt: input.scheduledAt, dueAt: due, originalDueAt: due, onTimeBasisDueAt: due,
    pointsEligible: false, dedupeKey: `adhoc:${p.id}:${assigneeId}:${input.scheduledAt.getTime()}`, createdBy: actor.id, createdAt: now, updatedAt: now,
  }).onConflictDoNothing().returning();
  if (!t) throw invalid("An identical ad-hoc task already exists for that time.");
  await scheduleTaskReminders(tx, t, settings, now);
  await log(tx, t.id, actor, "created", null, "open", { source: "adhoc" }, now);
  return t;
}

export const consultationSchema = z.object({
  patientId: z.string().uuid(),
  consultationType: z.string().trim().min(2).max(100),
  scheduledAt: z.coerce.date(),
  mode: z.enum(["phone_call", "whatsapp", "video_call", "in_person"]),
  durationMinutes: z.coerce.number().int().min(10).max(180).default(30),
  linkToTaskId: z.string().uuid().optional(),
  notes: z.string().trim().max(1000).optional(),
});

/** Operations (or clinicians) schedule a consultation; it either re-times an existing journey task or creates one. */
export async function scheduleConsultation(tx: Tx, actor: Actor, raw: z.input<typeof consultationSchema>, now = new Date()) {
  await requirePermission(tx, actor, "consultations.schedule");
  const input = consultationSchema.parse(raw);
  const settings = await getSettings(tx);
  if (input.scheduledAt < now) throw invalid("Choose a future time.", { scheduledAt: "Must be in the future" });
  assertWorkingDay(input.scheduledAt, settings);
  const [p] = await tx.select().from(patients).where(eq(patients.id, input.patientId));
  if (!p) throw notFound();
  if (!p.assignedNutritionistId) throw invalid("Assign a nutritionist before scheduling a consultation.");
  let taskId = input.linkToTaskId ?? null;
  if (taskId) {
    const [t] = await tx.select().from(tasks).where(and(eq(tasks.id, taskId), eq(tasks.patientId, p.id)));
    if (!t || !(OPEN_STATUSES as readonly string[]).includes(t.status)) throw invalid("Linked task must be an open task of this patient.");
    const locked = await loadTaskForUpdate(tx, taskId);
    await applyReschedule(tx, actor, locked, { scheduledAt: input.scheduledAt, reasonCategory: "patient_request", note: `Consultation scheduled by ${actor.name}` }, now);
  } else {
    const due = onWorkingDay(new Date(input.scheduledAt.getTime() + 4 * 3600_000), settings);
    const [t] = await tx.insert(tasks).values({
      patientId: p.id, taskType: "consultation", title: `${input.consultationType} consultation`, description: input.notes ?? null, source: "system",
      assigneeId: p.assignedNutritionistId, assigneeRole: "nutritionist", priority: "high", scheduledAt: input.scheduledAt, dueAt: due, originalDueAt: due, onTimeBasisDueAt: due,
      pointsEligible: true, dedupeKey: `consult:${p.id}:${input.scheduledAt.getTime()}`, createdBy: actor.id, createdAt: now, updatedAt: now,
    }).onConflictDoNothing().returning();
    if (!t) throw invalid("A consultation is already scheduled at that time.");
    taskId = t.id;
    await scheduleTaskReminders(tx, t, settings, now);
    await log(tx, t.id, actor, "created", null, "open", { source: "consultation" }, now);
  }
  const [c] = await tx.insert(consultations).values({
    patientId: p.id, taskId, nutritionistId: p.assignedNutritionistId, consultationType: input.consultationType, mode: input.mode,
    scheduledAt: input.scheduledAt, durationMinutes: input.durationMinutes, notes: input.notes ?? null, scheduledBy: actor.id, createdAt: now,
  }).returning();
  await notify(tx, { userId: p.assignedNutritionistId, category: "assignment", title: `Consultation scheduled: ${p.fullName} (${p.patientCode})`, body: `${input.consultationType} on ${fmtDateTime(input.scheduledAt)} via ${input.mode.replace("_", " ")}.`, previewText: `A consultation for ${p.patientCode} was scheduled.`, link: `/tasks/${taskId}`, taskId, patientId: p.id, dedupeKey: `consult:${c.id}` }, now);
  await audit(tx, actor, { action: "consultation.schedule", entityType: "consultation", entityId: c.id, summary: `Scheduled ${input.consultationType} for ${p.patientCode} at ${fmtDateTime(input.scheduledAt)}` });
  return c;
}

// ───────────────────────────── Verification (team leader evidence review) ─────────────────────────────
export async function verifyTask(tx: Tx, actor: Actor, taskId: string, input: { decision: "approved" | "rejected"; note: string; documentationScore?: number }, now = new Date()) {
  await requirePermission(tx, actor, "tasks.verify");
  const t = await loadTaskForUpdate(tx, taskId);
  if (t.verificationStatus !== "pending") throw invalid("This task is not awaiting verification.");
  if (t.completedBy === actor.id) throw forbidden("You cannot verify your own work.");
  if (actor.role === "team_leader" && t.completedBy) {
    const led = await ledTeamIds(tx, actor.id);
    const [e] = await tx.select({ teamId: employees.teamId }).from(employees).where(eq(employees.userId, t.completedBy));
    if (!e?.teamId || !led.includes(e.teamId)) throw forbidden("You can only verify work of your own team.");
  }
  if (input.decision === "rejected" && input.note.trim().length < 10) throw invalid("Explain why the evidence is rejected so the employee can respond or appeal.");
  await tx.update(tasks).set({ verificationStatus: input.decision, verifiedBy: actor.id, verifiedAt: now, verificationNote: input.note, updatedAt: now }).where(eq(tasks.id, taskId));
  await tx.insert(qualityReviews).values({ taskId, employeeId: t.completedBy!, reviewerId: actor.id, reviewType: "evidence_review", decision: input.decision, documentationScore: input.documentationScore ?? null, note: input.note, createdAt: now });
  if (input.decision === "approved") await confirmPendingForTask(tx, actor, taskId, now);
  else await rejectPendingForTask(tx, actor, taskId, input.note, now);
  await log(tx, taskId, actor, input.decision === "approved" ? "verified" : "rejected", t.status, t.status, { note: input.note, documentationScore: input.documentationScore }, now);
  await notify(tx, {
    userId: t.completedBy!,
    category: "reward",
    title: input.decision === "approved" ? `Evidence approved: ${t.title}` : `Evidence not approved: ${t.title}`,
    body: input.decision === "approved" ? "Pending points have been confirmed in your wallet." : `Reason: ${input.note}. You can submit an appeal from the task page.`,
    previewText: input.decision === "approved" ? "Your task evidence was approved." : "Your task evidence needs attention.",
    link: `/tasks/${taskId}`,
    taskId,
    dedupeKey: `verify:${taskId}:${input.decision}`,
  }, now);
  await audit(tx, actor, { action: `task.verify_${input.decision}`, entityType: "task", entityId: taskId, summary: `${input.decision === "approved" ? "Approved" : "Rejected"} evidence for "${t.title}"`, after: { note: input.note } });
}

export async function verificationQueue(tx: Tx, actor: Actor) {
  await requirePermission(tx, actor, "tasks.verify");
  const led = actor.role === "team_leader" ? await ledTeamIds(tx, actor.id) : null;
  const rows = await tx
    .select({ t: tasks, patientName: patients.fullName, patientCode: patients.patientCode, employeeName: users.fullName, typeName: taskTypes.name, record: followUpRecords })
    .from(tasks)
    .innerJoin(patients, eq(patients.id, tasks.patientId))
    .innerJoin(taskTypes, eq(taskTypes.code, tasks.taskType))
    .leftJoin(users, eq(users.id, tasks.completedBy))
    .leftJoin(followUpRecords, eq(followUpRecords.taskId, tasks.id))
    .where(and(eq(tasks.verificationStatus, "pending"), ne(tasks.completedBy, actor.id), led ? (led.length ? sql`${tasks.completedBy} in (select user_id from employees where team_id in (${sql.join(led.map((id) => sql`${id}::uuid`), sql`, `)}))` : sql`false`) : undefined))
    .orderBy(asc(tasks.completedAt));
  return rows;
}

export async function taskTypeList(tx: Tx) {
  return tx.select().from(taskTypes).orderBy(taskTypes.name);
}

export async function teamMembersForReassign(tx: Tx, actor: Actor) {
  const base = tx
    .select({ id: users.id, name: users.fullName, role: users.role, teamId: employees.teamId, teamName: teams.name })
    .from(users)
    .innerJoin(employees, eq(employees.userId, users.id))
    .leftJoin(teams, eq(teams.id, employees.teamId))
    .where(and(eq(users.isActive, true), actor.role === "team_leader" ? sql`${employees.teamId} in (select id from teams where leader_id = ${actor.id})` : undefined))
    .orderBy(users.fullName);
  return base;
}

export { isNull };
