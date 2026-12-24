import { and, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { asSystem, type Actor, type Tx } from "../db";
import {
  comments,
  consultations,
  documents,
  duplicateReviews,
  employees,
  escalations,
  followUpRecords,
  journeyTemplates,
  lifestyleLogs,
  memberships,
  membershipPlans,
  patientAssignments,
  patientCodeCounters,
  patientConsents,
  patientJourneys,
  patientMedications,
  patientMetrics,
  patients,
  tasks,
  teams,
  users,
} from "../db/schema";
import { blindIndex, decrypt, encrypt, normalizeEmail, normalizePhone } from "../crypto";
import { can, requirePermission } from "../auth/permissions";
import { AppError, forbidden, invalid, notFound } from "../errors";
import { getSettings } from "../settings";
import { audit } from "../audit";
import { addMonthsStr, addWorkingHours, diffDaysStr, todayStr } from "@/lib/time";
import { assignPatient, pickNutritionist } from "./assignment";
import { defaultOperationsUser, generateJourney, latestPublishedVersion } from "./journeys";
import { createEscalation } from "./escalations";
import { notify } from "./notifications";
import { addWorkingDays, nowOrNextWorkingSlot } from "../workdays";

// ───────────────────────────── Validation ─────────────────────────────
const optionalText = z.string().trim().max(2000).optional().transform((v) => (v ? v : undefined));
const optionalNumber = z
  .union([z.number(), z.string()])
  .optional()
  .transform((v) => (v === undefined || v === "" ? undefined : Number(v)))
  .refine((v) => v === undefined || Number.isFinite(v), "Must be a number");
const optionalDate = z.string().optional().transform((v) => (v ? v : undefined)).refine((v) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v), "Use YYYY-MM-DD");

export const patientInputSchema = z.object({
  fullName: z.string().trim().min(2, "Full name is required").max(120),
  phone: z.string().trim().min(8, "A valid phone number is required").max(20),
  email: z.string().trim().email("Invalid email").optional().or(z.literal("")).transform((v) => v || undefined),
  dateOfBirth: optionalDate,
  age: optionalNumber.refine((v) => v === undefined || (v >= 18 && v <= 110), "Age must be 18–110"),
  gender: optionalText,
  city: optionalText,
  state: optionalText,
  preferredLanguage: optionalText,
  occupation: optionalText,
  dietaryPreference: optionalText,
  goals: z.array(z.string().trim().min(1).max(200)).max(10).optional().default([]),
  healthConditions: optionalText,
  clinicianNotes: optionalText,
  emergencyContact: z.object({ name: optionalText, relation: optionalText, phone: optionalText }).optional(),
  communication: z.object({ channels: z.array(z.string()).default(["phone_call"]), preferredTime: optionalText, language: optionalText }).optional(),
  consent: z.object({ careDataProcessing: z.enum(["granted", "pending"]).default("pending"), whatsapp: z.boolean().default(false), email: z.boolean().default(false), notes: optionalText }).optional(),
  planId: z.string().uuid("Choose a membership plan"),
  enrollmentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enrollment date is required"),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Start date is required"),
  nutritionistId: z.union([z.literal("auto"), z.literal("unassigned"), z.string().uuid()]).default("auto"),
  templateId: z.string().uuid().optional(),
  baseline: z
    .object({
      hba1c: optionalNumber, hba1cDate: optionalDate,
      fastingGlucose: optionalNumber, fastingUnit: z.enum(["mg/dL", "mmol/L"]).default("mg/dL"), fastingDate: optionalDate,
      postMealGlucose: optionalNumber, postMealUnit: z.enum(["mg/dL", "mmol/L"]).default("mg/dL"), postMealDate: optionalDate,
      weightKg: optionalNumber, heightCm: optionalNumber, waistCm: optionalNumber, measuredDate: optionalDate,
      source: z.enum(["patient_reported", "lab_report", "clinical_verified"]).default("patient_reported"),
    })
    .optional(),
  medications: z.array(z.object({ name: z.string().trim().min(1).max(120), dosage: optionalText, frequency: optionalText })).max(20).optional().default([]),
  duplicateOverride: z.object({ confirmed: z.boolean(), reason: z.string().trim().min(5, "Explain why this is not a duplicate") }).optional(),
  source: z.enum(["manual", "csv", "ghl"]).default("manual"),
  ghlContactId: z.string().optional(),
});
export type PatientInput = z.input<typeof patientInputSchema>;

export class DuplicateFoundError extends AppError {
  constructor(public matches: { id: string; patientCode: string; fullName: string; reasons: string[] }[]) {
    super("Possible duplicate patient found. Review the matches before creating a new record.", "CONFLICT");
  }
}

// ───────────────────────────── Duplicates ─────────────────────────────
export async function findDuplicates(tx: Tx, input: { fullName: string; phone?: string | null; email?: string | null; age?: number | null; dateOfBirth?: string | null }, excludeId?: string) {
  const settings = await getSettings(tx);
  const conds: SQL[] = [];
  const phoneHash = blindIndex(normalizePhone(input.phone));
  const emailHash = blindIndex(normalizeEmail(input.email));
  if (settings.duplicates.matchPhone && phoneHash) conds.push(eq(patients.phoneHash, phoneHash));
  if (settings.duplicates.matchEmail && emailHash) conds.push(eq(patients.emailHash, emailHash));
  if (settings.duplicates.matchNameAndAge) {
    if (input.dateOfBirth) conds.push(and(sql`lower(${patients.fullName}) = ${input.fullName.trim().toLowerCase()}`, eq(patients.dateOfBirth, input.dateOfBirth))!);
    else if (input.age) conds.push(and(sql`lower(${patients.fullName}) = ${input.fullName.trim().toLowerCase()}`, sql`abs(coalesce(${patients.age}, -100) - ${input.age}) <= 1`)!);
  }
  if (!conds.length) return [];
  // Duplicate checks must see every record regardless of the caller's patient scope.
  const rows = await asSystem(tx, () =>
    tx.select({ id: patients.id, patientCode: patients.patientCode, fullName: patients.fullName, phoneHash: patients.phoneHash, emailHash: patients.emailHash, age: patients.age, dateOfBirth: patients.dateOfBirth })
      .from(patients)
      .where(and(or(...conds), sql`${patients.status} <> 'erased'`, excludeId ? sql`${patients.id} <> ${excludeId}` : undefined)),
  );
  return rows.map((r) => {
    const reasons: string[] = [];
    if (phoneHash && r.phoneHash === phoneHash) reasons.push("Same phone number");
    if (emailHash && r.emailHash === emailHash) reasons.push("Same email");
    if (r.fullName.toLowerCase() === input.fullName.trim().toLowerCase()) reasons.push(input.dateOfBirth ? "Same name and date of birth" : "Same name and similar age");
    return { id: r.id, patientCode: r.patientCode, fullName: r.fullName, reasons };
  });
}

async function nextPatientCode(tx: Tx, now: Date) {
  const d = todayStr(now);
  const prefix = `QC-${d.slice(2, 4)}${d.slice(5, 7)}`;
  const [row] = await tx
    .insert(patientCodeCounters)
    .values({ prefix, lastValue: 1 })
    .onConflictDoUpdate({ target: patientCodeCounters.prefix, set: { lastValue: sql`${patientCodeCounters.lastValue} + 1` } })
    .returning();
  return `${prefix}-${String(row.lastValue).padStart(4, "0")}`;
}

// ───────────────────────────── Missing information ─────────────────────────────
export type MissingItem = { key: string; label: string; owner: "operations" | "nutritionist" };

/**
 * Onboarding details that staff may confirm as "not available" (the patient has none or
 * will not share it). Consent and clinical baseline items can never be waived this way.
 */
export const NOT_AVAILABLE_ELIGIBLE: Record<string, string> = {
  email: "Email address",
  age: "Age or date of birth",
  emergency_contact: "Emergency contact",
};

export async function missingInformation(tx: Tx, patientId: string): Promise<MissingItem[]> {
  const [p] = await tx.select().from(patients).where(eq(patients.id, patientId));
  if (!p) return [];
  const out: MissingItem[] = [];
  const waived = new Set(p.infoNotAvailable ?? []);
  if (!p.emailEnc && !waived.has("email")) out.push({ key: "email", label: "Email address", owner: "operations" });
  if (!p.age && !p.dateOfBirth && !waived.has("age")) out.push({ key: "age", label: "Age or date of birth", owner: "operations" });
  if (!p.emergencyContactEnc && !waived.has("emergency_contact")) out.push({ key: "emergency_contact", label: "Emergency contact", owner: "operations" });
  const [consent] = await tx
    .select()
    .from(patientConsents)
    .where(and(eq(patientConsents.patientId, patientId), eq(patientConsents.purpose, "care_data_processing")))
    .orderBy(desc(patientConsents.recordedAt))
    .limit(1);
  if (!consent || consent.status !== "granted") out.push({ key: "consent", label: "Care data-processing consent", owner: "operations" });
  if (!p.dietaryPreference) out.push({ key: "diet", label: "Dietary preference", owner: "nutritionist" });
  if (!p.goals?.length) out.push({ key: "goals", label: "Patient goals", owner: "nutritionist" });
  // Clinical baseline (nutritionists only; operations cannot read clinical tables).
  const metricRows = await asSystem(tx, () =>
    tx.select({ t: patientMetrics.metricType }).from(patientMetrics).where(eq(patientMetrics.patientId, patientId)),
  );
  const have = new Set(metricRows.map((r) => r.t));
  if (!have.has("hba1c")) out.push({ key: "hba1c", label: "Baseline HbA1c", owner: "nutritionist" });
  if (!have.has("fasting_glucose")) out.push({ key: "fasting_glucose", label: "Fasting glucose", owner: "nutritionist" });
  if (!have.has("post_meal_glucose")) out.push({ key: "post_meal_glucose", label: "Post-meal glucose", owner: "nutritionist" });
  if (!have.has("weight")) out.push({ key: "weight", label: "Weight", owner: "nutritionist" });
  const medCount = await asSystem(tx, () => tx.select({ c: sql<number>`count(*)::int` }).from(patientMedications).where(eq(patientMedications.patientId, patientId)));
  if (!medCount[0]?.c) out.push({ key: "medications", label: "Current medications (or 'none reported')", owner: "nutritionist" });
  return out;
}

/**
 * Records that some onboarding details are not available for this patient, so they stop
 * generating follow-up tasks. Adding the detail to the record later clears it automatically.
 */
export async function markInfoNotAvailable(tx: Tx, actor: Actor | null, patientId: string, keys: string[], reason: string, now = new Date()) {
  const eligible = keys.filter((k) => k in NOT_AVAILABLE_ELIGIBLE);
  if (!eligible.length) return [];
  const [p] = await tx.select({ code: patients.patientCode, current: patients.infoNotAvailable }).from(patients).where(eq(patients.id, patientId));
  if (!p) throw notFound();
  const next = Array.from(new Set([...(p.current ?? []), ...eligible]));
  await tx.update(patients).set({ infoNotAvailable: next, updatedAt: now }).where(eq(patients.id, patientId));
  await asSystem(tx, () =>
    audit(tx, actor, {
      action: "patient.info_not_available",
      entityType: "patient",
      entityId: patientId,
      summary: `Marked as not available for ${p.code}: ${eligible.map((k) => NOT_AVAILABLE_ELIGIBLE[k]).join(", ")} — ${reason}`,
      before: { infoNotAvailable: p.current ?? [] },
      after: { infoNotAvailable: next },
    }),
  );
  return eligible;
}

// ───────────────────────────── Create ─────────────────────────────
export async function createPatient(tx: Tx, actor: Actor | null, raw: PatientInput, now = new Date()) {
  if (actor) await requirePermission(tx, actor, "patients.create");
  const parsed = patientInputSchema.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of parsed.error.issues) fieldErrors[i.path.join(".")] = i.message;
    throw invalid("Please correct the highlighted fields.", fieldErrors);
  }
  const input = parsed.data;
  const settings = await getSettings(tx);

  if (diffDaysStr(input.startDate, input.enrollmentDate) < 0) throw invalid("Membership start date cannot be before enrollment date.", { startDate: "Before enrollment" });
  if (input.medications.length && actor && !(await can(tx, actor, "clinical.record"))) {
    throw forbidden("Only authorised clinical staff can enter medications.");
  }
  const canEnterClinicalBaseline = !actor || (await can(tx, actor, "clinical.record"));

  const dups = await findDuplicates(tx, { fullName: input.fullName, phone: input.phone, email: input.email, age: input.age ?? null, dateOfBirth: input.dateOfBirth ?? null });
  if (dups.length && !input.duplicateOverride?.confirmed) throw new DuplicateFoundError(dups);

  const [plan] = await tx.select().from(membershipPlans).where(eq(membershipPlans.id, input.planId));
  if (!plan || !plan.isActive) throw invalid("Selected membership plan is not available.", { planId: "Unavailable" });

  const patientCode = await nextPatientCode(tx, now);
  const phoneNorm = normalizePhone(input.phone);
  const emailNorm = normalizeEmail(input.email);
  const emergency = input.emergencyContact && (input.emergencyContact.name || input.emergencyContact.phone) ? JSON.stringify(input.emergencyContact) : null;

  const [patient] = await tx
    .insert(patients)
    .values({
      patientCode,
      fullName: input.fullName,
      phoneEnc: encrypt(input.phone),
      phoneHash: blindIndex(phoneNorm),
      phoneLast4: phoneNorm ? phoneNorm.slice(-4) : null,
      emailEnc: encrypt(input.email),
      emailHash: blindIndex(emailNorm),
      dateOfBirth: input.dateOfBirth ?? null,
      age: input.age ?? (input.dateOfBirth ? Math.floor(diffDaysStr(todayStr(now), input.dateOfBirth) / 365.25) : null),
      gender: input.gender ?? null,
      city: input.city ?? null,
      state: input.state ?? null,
      preferredLanguage: input.preferredLanguage ?? null,
      occupation: input.occupation ?? null,
      dietaryPreference: input.dietaryPreference ?? null,
      goals: input.goals,
      healthConditionsEnc: canEnterClinicalBaseline ? encrypt(input.healthConditions) : null,
      clinicianNotesEnc: canEnterClinicalBaseline ? encrypt(input.clinicianNotes) : null,
      emergencyContactEnc: encrypt(emergency),
      communicationPrefs: { channels: input.communication?.channels ?? ["phone_call"], preferredTime: input.communication?.preferredTime, language: input.communication?.language ?? input.preferredLanguage },
      onboardingSlaDueAt: new Date(now.getTime() + settings.sla.onboardingHours * 3600_000),
      assignmentSlaDueAt: addWorkingHours(now, settings.sla.assignmentWorkingHours, settings.org.workingHours),
      source: input.source,
      ghlContactId: input.ghlContactId ?? null,
      createdBy: actor?.id ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  const endDate = addMonthsStr(input.startDate, plan.durationMonths);
  const [membership] = await tx
    .insert(memberships)
    .values({ patientId: patient.id, planId: plan.id, enrollmentDate: input.enrollmentDate, startDate: input.startDate, endDate, durationMonths: plan.durationMonths, status: diffDaysStr(input.startDate, todayStr(now)) > 0 ? "upcoming" : "active", createdBy: actor?.id ?? null, createdAt: now })
    .returning();

  const consent: { careDataProcessing: "granted" | "pending"; whatsapp: boolean; email: boolean; notes?: string } = input.consent ?? { careDataProcessing: "pending", whatsapp: false, email: false };
  await tx.insert(patientConsents).values([
    { patientId: patient.id, purpose: "care_data_processing", status: consent.careDataProcessing, recordedBy: actor?.id ?? null, recordedAt: now, notes: consent.notes ?? null },
    { patientId: patient.id, purpose: "whatsapp_communication", status: consent.whatsapp ? "granted" : "pending", recordedBy: actor?.id ?? null, recordedAt: now },
    { patientId: patient.id, purpose: "email_communication", status: consent.email ? "granted" : "pending", recordedBy: actor?.id ?? null, recordedAt: now },
  ]);

  // Baseline values (clinical tables: written through the system context after the permission check above).
  const b = input.baseline;
  if (b && canEnterClinicalBaseline) {
    const measured = (d?: string) => new Date(`${d ?? b.measuredDate ?? input.enrollmentDate}T09:00:00+05:30`);
    const rows: (typeof patientMetrics.$inferInsert)[] = [];
    const base = { patientId: patient.id, source: b.source, isBaseline: true, recordedBy: actor?.id ?? null, createdAt: now };
    if (b.hba1c !== undefined) rows.push({ ...base, metricType: "hba1c", value: b.hba1c, unit: "%", measuredAt: measured(b.hba1cDate) });
    if (b.fastingGlucose !== undefined) rows.push({ ...base, metricType: "fasting_glucose", value: b.fastingGlucose, unit: b.fastingUnit, measuredAt: measured(b.fastingDate) });
    if (b.postMealGlucose !== undefined) rows.push({ ...base, metricType: "post_meal_glucose", value: b.postMealGlucose, unit: b.postMealUnit, measuredAt: measured(b.postMealDate) });
    if (b.weightKg !== undefined) rows.push({ ...base, metricType: "weight", value: b.weightKg, unit: "kg", measuredAt: measured() });
    if (b.heightCm !== undefined) rows.push({ ...base, metricType: "height", value: b.heightCm, unit: "cm", measuredAt: measured() });
    if (b.waistCm !== undefined) rows.push({ ...base, metricType: "waist", value: b.waistCm, unit: "cm", measuredAt: measured() });
    if (rows.length) await asSystem(tx, () => tx.insert(patientMetrics).values(rows));
  }
  if (input.medications.length) {
    await asSystem(tx, () =>
      tx.insert(patientMedications).values(input.medications.map((m) => ({ patientId: patient.id, name: m.name, dosage: m.dosage ?? null, frequency: m.frequency ?? null, source: "patient_reported" as const, recordedBy: actor?.id ?? null, createdAt: now }))),
    );
  }

  // Assignment (manual or workload-based). Failure to find capacity leaves the patient unassigned + SLA tracking.
  let assignedTo: string | null = null;
  let assignmentNote: string | null = null;
  if (input.nutritionistId !== "unassigned") {
    if (input.nutritionistId === "auto") {
      const pick = await pickNutritionist(tx, now);
      if (pick) {
        await assignPatient(tx, actor, { patientId: patient.id, nutritionistId: pick.id, reason: pick.reason, method: "workload" }, now);
        assignedTo = pick.id;
      } else assignmentNote = "No nutritionist with capacity — left unassigned.";
    } else {
      await assignPatient(tx, actor, { patientId: patient.id, nutritionistId: input.nutritionistId, reason: "Selected at registration", method: input.source === "ghl" ? "webhook" : "manual" }, now);
      assignedTo = input.nutritionistId;
    }
  }

  // Journey generation.
  const templateId = input.templateId ?? plan.journeyTemplateId;
  const version = await latestPublishedVersion(tx, templateId);
  const opsUser = actor?.role === "operations" ? actor.id : await defaultOperationsUser(tx);
  const lateDays = diffDaysStr(todayStr(now), input.startDate);
  const journey = await generateJourney(
    tx,
    actor,
    { patientId: patient.id, membershipId: membership.id, templateVersionId: version.id, cycleNumber: 1, startDate: input.startDate, nutritionistId: assignedTo, operationsUserId: opsUser, pastPolicy: lateDays > 3 ? "skip" : "keep" },
    now,
    settings,
  );

  // Missing information becomes visible pending work.
  const missing = await missingInformation(tx, patient.id);
  const adminMissing = missing.filter((m) => m.owner === "operations");
  if (adminMissing.length && opsUser) {
    const collectAt = nowOrNextWorkingSlot(new Date(now.getTime() + 2 * 3600_000), settings);
    const collectDue = addWorkingDays(collectAt, 2, settings);
    const [t] = await tx
      .insert(tasks)
      .values({
        patientId: patient.id,
        journeyId: journey.journey.id,
        taskType: "admin_issue",
        title: "Collect pending onboarding information",
        description: `Pending: ${adminMissing.map((m) => m.label).join(", ")}`,
        focus: adminMissing.map((m) => m.label),
        source: "system",
        assigneeId: opsUser,
        assigneeRole: "operations",
        phase: 1,
        priority: "normal",
        scheduledAt: collectAt,
        dueAt: collectDue,
        originalDueAt: collectDue,
        onTimeBasisDueAt: collectDue,
        dedupeKey: `missing-admin:${patient.id}:1`,
        createdBy: actor?.id ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning();
    if (t) {
      const { scheduleTaskReminders } = await import("./reminders");
      await scheduleTaskReminders(tx, t, settings, now);
    }
  }

  if (dups.length && input.duplicateOverride?.confirmed) {
    await asSystem(tx, () =>
      audit(tx, actor, { action: "patient.duplicate_override", entityType: "patient", entityId: patient.id, summary: `Created despite ${dups.length} possible duplicate(s): ${input.duplicateOverride!.reason}`, after: { matches: dups.map((d) => d.patientCode) } }),
    );
  }
  await audit(tx, actor, {
    action: "patient.create",
    entityType: "patient",
    entityId: patient.id,
    summary: `Registered ${patientCode} on ${plan.name}; journey v${journey.version.version} generated with ${journey.createdTasks} tasks${assignmentNote ? `; ${assignmentNote}` : ""}`,
    after: { patientCode, planId: plan.id, startDate: input.startDate, endDate, nutritionistId: assignedTo, source: input.source },
  });
  return { patient, membership, journey: journey.journey, tasksCreated: journey.createdTasks, assignedTo, missing };
}

// ───────────────────────────── Read ─────────────────────────────
export type PatientListFilters = { q?: string; status?: string; phase?: string; nutritionistId?: string; teamId?: string; planId?: string; followUp?: "overdue" | "due_today" | "no_contact" | "unresponsive" | "unassigned" | "onboarding" | "escalated" | "renewal"; mine?: boolean; limit?: number };

export async function listPatients(tx: Tx, actor: Actor, f: PatientListFilters = {}, now = new Date()) {
  const settings = await getSettings(tx);
  const where: SQL[] = [sql`${patients.status} <> 'erased'`];
  if (f.q) {
    const q = f.q.trim();
    const phoneHash = blindIndex(normalizePhone(q));
    where.push(or(ilike(patients.fullName, `%${q}%`), ilike(patients.patientCode, `%${q}%`), phoneHash ? eq(patients.phoneHash, phoneHash) : undefined, /^\d{4}$/.test(q) ? eq(patients.phoneLast4, q) : undefined)!);
  }
  if (f.status) where.push(eq(patients.status, f.status as "active"));
  if (f.nutritionistId) where.push(eq(patients.assignedNutritionistId, f.nutritionistId));
  if (f.mine) where.push(eq(patients.assignedNutritionistId, actor.id));
  if (f.teamId) where.push(eq(patients.teamId, f.teamId));
  if (f.followUp === "unassigned") where.push(isNull(patients.assignedNutritionistId));
  if (f.followUp === "onboarding") where.push(sql`${patients.onboardingStatus} <> 'completed'`);
  if (f.followUp === "escalated") where.push(sql`exists (select 1 from escalations e where e.patient_id = ${patients.id} and e.status <> 'resolved')`);
  if (f.followUp === "renewal") where.push(sql`exists (select 1 from memberships m where m.patient_id = ${patients.id} and m.status = 'active' and m.end_date <= (current_date + ${settings.org.renewalWindowDays}::int))`);
  if (f.followUp === "unresponsive") where.push(inArray(patients.engagementStatus, ["at_risk", "unresponsive"]));
  if (f.followUp === "no_contact") where.push(sql`(${patients.lastContactAt} is null or ${patients.lastContactAt} < ${new Date(now.getTime() - settings.org.noRecentContactDays * 86400_000)})`);
  if (f.followUp === "overdue") where.push(sql`exists (select 1 from tasks t where t.patient_id = ${patients.id} and t.status in ('open','in_progress') and t.due_at < ${now})`);
  if (f.followUp === "due_today") where.push(sql`exists (select 1 from tasks t where t.patient_id = ${patients.id} and t.status in ('open','in_progress') and t.due_at::date = (${now}::timestamptz at time zone 'Asia/Kolkata')::date)`);
  if (f.planId) where.push(sql`exists (select 1 from memberships m where m.patient_id = ${patients.id} and m.plan_id = ${f.planId})`);
  if (f.phase) where.push(sql`exists (select 1 from patient_journeys j join journey_milestones jm on jm.journey_id = j.id where j.patient_id = ${patients.id} and j.status = 'active' and jm.status = 'pending' group by j.id having min(jm.phase) = ${Number(f.phase)})`);

  const rows = await tx
    .select({
      p: patients,
      nutritionistName: users.fullName,
      teamName: teams.name,
      nextTaskId: sql<string | null>`(select t.id from tasks t where t.patient_id = ${patients.id} and t.status in ('open','in_progress') order by t.due_at limit 1)`,
      nextTaskTitle: sql<string | null>`(select t.title from tasks t where t.patient_id = ${patients.id} and t.status in ('open','in_progress') order by t.due_at limit 1)`,
      nextTaskDue: sql<Date | null>`(select t.due_at from tasks t where t.patient_id = ${patients.id} and t.status in ('open','in_progress') order by t.due_at limit 1)`,
      overdueCount: sql<number>`(select count(*)::int from tasks t where t.patient_id = ${patients.id} and t.status in ('open','in_progress') and t.due_at < ${now})`,
      openEscalations: sql<number>`(select count(*)::int from escalations e where e.patient_id = ${patients.id} and e.status <> 'resolved')`,
      membershipEnd: sql<string | null>`(select max(m.end_date)::text from memberships m where m.patient_id = ${patients.id})`,
      planName: sql<string | null>`(select mp.name from memberships m join membership_plans mp on mp.id = m.plan_id where m.patient_id = ${patients.id} order by m.end_date desc limit 1)`,
    })
    .from(patients)
    .leftJoin(users, eq(users.id, patients.assignedNutritionistId))
    .leftJoin(teams, eq(teams.id, patients.teamId))
    .where(and(...where))
    .orderBy(desc(patients.createdAt))
    .limit(f.limit ?? 200);
  return rows.map((r) => ({
    id: r.p.id,
    patientCode: r.p.patientCode,
    fullName: r.p.fullName,
    phoneLast4: r.p.phoneLast4,
    status: r.p.status,
    onboardingStatus: r.p.onboardingStatus,
    engagementStatus: r.p.engagementStatus,
    lastContactAt: r.p.lastContactAt,
    createdAt: r.p.createdAt,
    nutritionistId: r.p.assignedNutritionistId,
    nutritionistName: r.nutritionistName,
    teamName: r.teamName,
    nextTaskId: r.nextTaskId,
    nextTaskTitle: r.nextTaskTitle,
    nextTaskDue: r.nextTaskDue ? new Date(r.nextTaskDue) : null,
    overdueCount: r.overdueCount,
    openEscalations: r.openEscalations,
    membershipEnd: r.membershipEnd,
    planName: r.planName,
  }));
}

export async function getPatientDetail(tx: Tx, actor: Actor, patientId: string, now = new Date()) {
  const [p] = await tx.select().from(patients).where(eq(patients.id, patientId));
  if (!p) throw notFound();
  const clinicalAccess = actor.role !== "operations";
  const [nutritionist] = p.assignedNutritionistId ? await tx.select({ id: users.id, name: users.fullName, email: users.email }).from(users).where(eq(users.id, p.assignedNutritionistId)) : [];
  const [team] = p.teamId ? await tx.select({ id: teams.id, name: teams.name, leaderId: teams.leaderId, leaderName: users.fullName }).from(teams).leftJoin(users, eq(users.id, teams.leaderId)).where(eq(teams.id, p.teamId)) : [];
  const membershipRows = await tx
    .select({ m: memberships, planName: membershipPlans.name, planCode: membershipPlans.code })
    .from(memberships)
    .innerJoin(membershipPlans, eq(membershipPlans.id, memberships.planId))
    .where(eq(memberships.patientId, patientId))
    .orderBy(desc(memberships.endDate));
  const consents = await tx.select().from(patientConsents).where(eq(patientConsents.patientId, patientId)).orderBy(desc(patientConsents.recordedAt));
  const latestConsent = new Map<string, (typeof consents)[number]>();
  for (const c of consents) if (!latestConsent.has(c.purpose)) latestConsent.set(c.purpose, c);
  const assignments = await tx
    .select({ a: patientAssignments, name: users.fullName })
    .from(patientAssignments)
    .innerJoin(users, eq(users.id, patientAssignments.nutritionistId))
    .where(eq(patientAssignments.patientId, patientId))
    .orderBy(desc(patientAssignments.startedAt));
  const missing = await missingInformation(tx, patientId);
  let emergency: { name?: string; relation?: string; phone?: string } | null = null;
  try {
    emergency = p.emergencyContactEnc ? JSON.parse(decrypt(p.emergencyContactEnc) ?? "null") : null;
  } catch {
    emergency = null;
  }
  const membership = membershipRows[0];
  await asSystem(tx, () => audit(tx, actor, { action: "patient.view", entityType: "patient", entityId: patientId, summary: `Viewed ${p.patientCode}` }));
  return {
    id: p.id,
    patientCode: p.patientCode,
    fullName: p.fullName,
    phone: decrypt(p.phoneEnc),
    email: decrypt(p.emailEnc),
    dateOfBirth: p.dateOfBirth,
    age: p.age,
    gender: p.gender,
    city: p.city,
    state: p.state,
    preferredLanguage: p.preferredLanguage,
    occupation: p.occupation,
    dietaryPreference: p.dietaryPreference,
    goals: p.goals,
    healthConditions: clinicalAccess ? decrypt(p.healthConditionsEnc) : null,
    clinicianNotes: clinicalAccess ? decrypt(p.clinicianNotesEnc) : null,
    clinicalAccess,
    emergencyContact: emergency,
    communicationPrefs: p.communicationPrefs,
    status: p.status,
    onboardingStatus: p.onboardingStatus,
    onboardingSlaDueAt: p.onboardingSlaDueAt,
    onboardingCompletedAt: p.onboardingCompletedAt,
    assignmentSlaDueAt: p.assignmentSlaDueAt,
    engagementStatus: p.engagementStatus,
    consecutiveUnreachable: p.consecutiveUnreachable,
    infoNotAvailable: (p.infoNotAvailable ?? []).map((k) => NOT_AVAILABLE_ELIGIBLE[k] ?? k),
    lastContactAt: p.lastContactAt,
    source: p.source,
    createdAt: p.createdAt,
    nutritionist: nutritionist ?? null,
    team: team ?? null,
    memberships: membershipRows.map((r) => ({ ...r.m, planName: r.planName, planCode: r.planCode })),
    membership: membership ? { ...membership.m, planName: membership.planName, daysRemaining: diffDaysStr(membership.m.endDate, todayStr(now)) } : null,
    consents: Object.fromEntries(latestConsent),
    consentHistory: consents,
    assignments: assignments.map((a) => ({ ...a.a, nutritionistName: a.name })),
    missing,
  };
}

// ───────────────────────────── Update ─────────────────────────────
export const adminUpdateSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(8).max(20),
  email: z.string().trim().email().optional().or(z.literal("")).transform((v) => v || undefined),
  dateOfBirth: optionalDate,
  age: optionalNumber,
  gender: optionalText,
  city: optionalText,
  state: optionalText,
  preferredLanguage: optionalText,
  occupation: optionalText,
  emergencyName: optionalText,
  emergencyRelation: optionalText,
  emergencyPhone: optionalText,
  channels: z.array(z.string()).default([]),
  preferredTime: optionalText,
});

export async function updatePatientAdmin(tx: Tx, actor: Actor, patientId: string, raw: unknown, now = new Date()) {
  await requirePermission(tx, actor, "patients.update_admin");
  const input = adminUpdateSchema.parse(raw);
  const [p] = await tx.select().from(patients).where(eq(patients.id, patientId));
  if (!p) throw notFound();
  const dups = await findDuplicates(tx, { fullName: input.fullName, phone: input.phone, email: input.email }, patientId);
  const phoneDup = dups.find((d) => d.reasons.includes("Same phone number") || d.reasons.includes("Same email"));
  if (phoneDup) throw invalid(`Another patient (${phoneDup.patientCode}) already uses this phone/email.`);
  const phoneNorm = normalizePhone(input.phone);
  const emergency = input.emergencyName || input.emergencyPhone ? JSON.stringify({ name: input.emergencyName, relation: input.emergencyRelation, phone: input.emergencyPhone }) : null;
  await tx
    .update(patients)
    .set({
      fullName: input.fullName,
      phoneEnc: encrypt(input.phone),
      phoneHash: blindIndex(phoneNorm),
      phoneLast4: phoneNorm?.slice(-4) ?? null,
      emailEnc: encrypt(input.email),
      emailHash: blindIndex(normalizeEmail(input.email)),
      dateOfBirth: input.dateOfBirth ?? null,
      age: input.age ?? p.age,
      gender: input.gender ?? null,
      city: input.city ?? null,
      state: input.state ?? null,
      preferredLanguage: input.preferredLanguage ?? null,
      occupation: input.occupation ?? null,
      emergencyContactEnc: encrypt(emergency),
      communicationPrefs: { ...p.communicationPrefs, channels: input.channels.length ? input.channels : p.communicationPrefs.channels, preferredTime: input.preferredTime },
      updatedAt: now,
    })
    .where(eq(patients.id, patientId));
  await audit(tx, actor, { action: "patient.update_admin", entityType: "patient", entityId: patientId, summary: `Updated administrative details of ${p.patientCode}`, after: { fields: Object.keys(input) } });
}

export const clinicalUpdateSchema = z.object({
  dietaryPreference: optionalText,
  goals: z.array(z.string().trim().min(1).max(200)).max(10).default([]),
  healthConditions: optionalText,
  clinicianNotes: optionalText,
});

export async function updatePatientClinical(tx: Tx, actor: Actor, patientId: string, raw: unknown, now = new Date()) {
  await requirePermission(tx, actor, "patients.update_clinical");
  const input = clinicalUpdateSchema.parse(raw);
  const [p] = await tx.select().from(patients).where(eq(patients.id, patientId));
  if (!p) throw notFound();
  await tx
    .update(patients)
    .set({ dietaryPreference: input.dietaryPreference ?? null, goals: input.goals, healthConditionsEnc: encrypt(input.healthConditions), clinicianNotesEnc: encrypt(input.clinicianNotes), updatedAt: now })
    .where(eq(patients.id, patientId));
  await audit(tx, actor, { action: "patient.update_clinical", entityType: "patient", entityId: patientId, summary: `Updated care-plan details of ${p.patientCode}` });
}

export async function recordConsent(tx: Tx, actor: Actor, patientId: string, input: { purpose: string; status: "granted" | "withdrawn" | "pending"; capturedVia: string; notes?: string }, now = new Date()) {
  await requirePermission(tx, actor, "patients.update_admin");
  const allowed = ["care_data_processing", "whatsapp_communication", "email_communication", "research"];
  if (!allowed.includes(input.purpose)) throw invalid("Unknown consent purpose.");
  const [p] = await tx.select({ id: patients.id, code: patients.patientCode }).from(patients).where(eq(patients.id, patientId));
  if (!p) throw notFound();
  await tx.insert(patientConsents).values({ patientId, purpose: input.purpose, status: input.status, capturedVia: input.capturedVia, notes: input.notes ?? null, recordedBy: actor.id, recordedAt: now });
  await audit(tx, actor, { action: "patient.consent", entityType: "patient", entityId: patientId, summary: `Consent ${input.purpose} → ${input.status} for ${p.code}` });
}

// ───────────────────────────── Data-protection controls ─────────────────────────────
/** Right to erasure: removes personal & clinical data while keeping de-identified operational history. */
export async function erasePatient(tx: Tx, actor: Actor, patientId: string, reason: string, now = new Date()) {
  await requirePermission(tx, actor, "patients.erase");
  if (reason.trim().length < 10) throw invalid("Record the legal basis / request reference for erasure.");
  const [p] = await tx.select().from(patients).where(eq(patients.id, patientId));
  if (!p) throw notFound();
  await tx.delete(patientMetrics).where(eq(patientMetrics.patientId, patientId));
  await tx.delete(lifestyleLogs).where(eq(lifestyleLogs.patientId, patientId));
  await tx.delete(patientMedications).where(eq(patientMedications.patientId, patientId));
  await tx.update(followUpRecords).set({ summary: "[erased]", barriers: null, actionsAgreed: null }).where(eq(followUpRecords.patientId, patientId));
  await tx.update(documents).set({ deletedAt: now, fileName: "[erased]" }).where(eq(documents.patientId, patientId));
  await tx.update(comments).set({ body: "[erased]" }).where(eq(comments.patientId, patientId));
  await tx.update(consultations).set({ notes: null }).where(eq(consultations.patientId, patientId));
  await tx.update(tasks).set({ status: "cancelled", updatedAt: now }).where(and(eq(tasks.patientId, patientId), inArray(tasks.status, ["open", "in_progress"])));
  await tx.update(escalations).set({ reason: "[erased]", details: null }).where(eq(escalations.patientId, patientId));
  await tx.update(patientJourneys).set({ status: "cancelled" }).where(and(eq(patientJourneys.patientId, patientId), eq(patientJourneys.status, "active")));
  await tx
    .update(patients)
    .set({
      fullName: `Erased patient ${p.patientCode}`, phoneEnc: null, phoneHash: null, phoneLast4: null, emailEnc: null, emailHash: null,
      dateOfBirth: null, gender: null, city: null, state: null, occupation: null, dietaryPreference: null, goals: [],
      healthConditionsEnc: null, clinicianNotesEnc: null, emergencyContactEnc: null, ghlContactId: null,
      status: "erased", erasedAt: now, updatedAt: now,
    })
    .where(eq(patients.id, patientId));
  await asSystem(tx, async () => {
    const { reminders } = await import("../db/schema");
    await tx.update(reminders).set({ status: "cancelled" }).where(and(sql`${reminders.taskId} in (select id from tasks where patient_id = ${patientId})`, eq(reminders.status, "pending")));
  });
  await audit(tx, actor, { action: "patient.erase", entityType: "patient", entityId: patientId, summary: `Anonymised ${p.patientCode}: ${reason}` });
}

/** Right to access: full export of a patient's personal data. */
export async function exportPatientData(tx: Tx, actor: Actor, patientId: string) {
  await requirePermission(tx, actor, "patients.export_data");
  const detail = await getPatientDetail(tx, actor, patientId);
  const [metrics, lifestyle, meds, followUps, docs] = await Promise.all([
    tx.select().from(patientMetrics).where(eq(patientMetrics.patientId, patientId)),
    tx.select().from(lifestyleLogs).where(eq(lifestyleLogs.patientId, patientId)),
    tx.select().from(patientMedications).where(eq(patientMedications.patientId, patientId)),
    tx.select().from(followUpRecords).where(eq(followUpRecords.patientId, patientId)),
    tx.select({ id: documents.id, fileName: documents.fileName, category: documents.category, createdAt: documents.createdAt }).from(documents).where(eq(documents.patientId, patientId)),
  ]);
  await audit(tx, actor, { action: "patient.export", entityType: "patient", entityId: patientId, summary: `Exported personal data of ${detail.patientCode}` });
  return { exportedAt: new Date().toISOString(), patient: detail, metrics, lifestyle, medications: meds, followUps, documents: docs };
}

// ───────────────────────────── Duplicate review queue ─────────────────────────────
export async function queueDuplicateReview(tx: Tx, source: string, candidate: Record<string, unknown>, matches: { id: string; reasons: string[] }[]) {
  return asSystem(tx, async () => {
    const [r] = await tx
      .insert(duplicateReviews)
      .values({ source, candidateEnc: encrypt(JSON.stringify(candidate))!, candidateName: String(candidate.fullName ?? "Unknown"), matchedPatientIds: matches.map((m) => m.id), matchReasons: [...new Set(matches.flatMap((m) => m.reasons))] })
      .returning();
    const opsLead = await tx.select({ id: users.id }).from(employees).innerJoin(users, eq(users.id, employees.userId)).where(eq(employees.isOperationsLead, true));
    for (const o of opsLead) {
      await notify(tx, { userId: o.id, category: "system", title: `Duplicate review needed: ${String(candidate.fullName ?? "")}`, body: `Incoming ${source} record matches ${matches.length} existing patient(s).`, previewText: "A possible duplicate patient record needs review.", link: "/patients/duplicates", dedupeKey: `dupreview:${r.id}:${o.id}` });
    }
    return r;
  });
}

export async function listDuplicateReviews(tx: Tx, actor: Actor) {
  await requirePermission(tx, actor, "duplicates.review");
  const rows = await tx.select().from(duplicateReviews).orderBy(desc(duplicateReviews.createdAt)).limit(100);
  const ids = [...new Set(rows.flatMap((r) => r.matchedPatientIds))];
  const matched = ids.length ? await asSystem(tx, () => tx.select({ id: patients.id, code: patients.patientCode, name: patients.fullName }).from(patients).where(inArray(patients.id, ids))) : [];
  const byId = new Map(matched.map((m) => [m.id, m]));
  return rows.map((r) => {
    let candidate: Record<string, unknown> = {};
    try {
      candidate = JSON.parse(decrypt(r.candidateEnc) ?? "{}");
    } catch {
      candidate = {};
    }
    return { ...r, candidate, matches: r.matchedPatientIds.map((id) => byId.get(id)).filter(Boolean) as { id: string; code: string; name: string }[] };
  });
}

export async function resolveDuplicateReview(tx: Tx, actor: Actor, reviewId: string, decision: "created_new" | "dismissed" | "merged", note: string, now = new Date()) {
  await requirePermission(tx, actor, "duplicates.review");
  const [r] = await tx.select().from(duplicateReviews).where(eq(duplicateReviews.id, reviewId)).for("update");
  if (!r) throw notFound();
  if (r.status !== "open") throw invalid("This review has already been resolved.");
  let createdId: string | null = null;
  if (decision === "created_new") {
    const candidate = JSON.parse(decrypt(r.candidateEnc) ?? "{}");
    const res = await createPatient(tx, actor.role === "operations" || actor.role === "super_admin" ? actor : null, { ...candidate, duplicateOverride: { confirmed: true, reason: note || "Reviewed: not a duplicate" } }, now);
    createdId = res.patient.id;
  }
  await asSystem(tx, () => tx.update(duplicateReviews).set({ status: decision, resolutionNote: note, resolvedBy: actor.id, resolvedAt: now }).where(eq(duplicateReviews.id, reviewId)));
  await audit(tx, actor, { action: "duplicate.resolve", entityType: "duplicate_review", entityId: reviewId, summary: `Duplicate review resolved: ${decision}`, after: { note, createdId } });
  return createdId;
}

/** Scheduler job: unassigned patients beyond the assignment SLA → escalate to operations lead. */
export async function escalateUnassignedPatients(tx: Tx, now = new Date()) {
  const rows = await tx.select().from(patients).where(and(isNull(patients.assignedNutritionistId), eq(patients.status, "active"), sql`${patients.assignmentSlaDueAt} <= ${now}`));
  let created = 0;
  for (const p of rows) {
    const e = await createEscalation(tx, {
      type: "unassigned_patient", severity: "high", ruleCode: "unassigned_patient", notifyRole: "operations_lead", patientId: p.id,
      reason: `${p.fullName} (${p.patientCode}) has not been assigned a nutritionist within the assignment SLA.`,
      dedupeKey: `unassigned_patient:${p.id}`,
    }, now);
    if (e) created++;
  }
  return created;
}

/** Scheduler job: onboarding not completed by the onboarding SLA → escalate to team leader. */
export async function escalateOverdueOnboarding(tx: Tx, now = new Date()) {
  const rows = await tx.select().from(patients).where(and(sql`${patients.onboardingStatus} <> 'completed'`, eq(patients.status, "active"), sql`${patients.onboardingSlaDueAt} <= ${now}`));
  let created = 0;
  for (const p of rows) {
    const e = await createEscalation(tx, {
      type: "onboarding_overdue", severity: "high", ruleCode: "onboarding_overdue", notifyRole: "team_leader", patientId: p.id,
      reason: `Onboarding for ${p.fullName} (${p.patientCode}) was not completed within the onboarding SLA.`,
      dedupeKey: `onboarding_overdue:${p.id}`,
    }, now);
    if (e) created++;
  }
  return created;
}

export async function listJourneyTemplates(tx: Tx) {
  return tx.select().from(journeyTemplates).where(eq(journeyTemplates.isActive, true)).orderBy(journeyTemplates.name);
}
