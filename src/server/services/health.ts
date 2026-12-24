/**
 * Health monitoring. Records are tagged by source so patient-reported values are always
 * distinguishable from verified clinical/lab records. The system never generates
 * medication changes, diagnoses, or outcome promises; approved thresholds only route
 * a record to qualified clinicians through the escalation protocol.
 */
import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Actor, Tx } from "../db";
import { clinicalAlertThresholds, lifestyleLogs, patientMedications, patientMetrics, patients, users } from "../db/schema";
import { can, requirePermission } from "../auth/permissions";
import { forbidden, invalid, notFound } from "../errors";
import { getSettings } from "../settings";
import { createEscalation } from "./escalations";
import { audit } from "../audit";

export const METRIC_META: Record<string, { label: string; units: string[]; min: number; max: number }> = {
  hba1c: { label: "HbA1c", units: ["%"], min: 3, max: 20 },
  fasting_glucose: { label: "Fasting glucose", units: ["mg/dL", "mmol/L"], min: 20, max: 700 },
  post_meal_glucose: { label: "Post-meal glucose", units: ["mg/dL", "mmol/L"], min: 20, max: 800 },
  random_glucose: { label: "Random glucose", units: ["mg/dL", "mmol/L"], min: 20, max: 800 },
  weight: { label: "Weight", units: ["kg"], min: 20, max: 300 },
  height: { label: "Height", units: ["cm"], min: 100, max: 230 },
  waist: { label: "Waist", units: ["cm"], min: 40, max: 200 },
  blood_pressure: { label: "Blood pressure", units: ["mmHg"], min: 50, max: 260 },
};

export const metricSchema = z.object({
  metricType: z.enum(["hba1c", "fasting_glucose", "post_meal_glucose", "random_glucose", "weight", "height", "waist", "blood_pressure"]),
  value: z.coerce.number(),
  value2: z.coerce.number().optional().nullable(),
  unit: z.string(),
  measuredAt: z.coerce.date(),
  source: z.enum(["patient_reported", "clinical_verified", "lab_report"]),
  notes: z.string().trim().max(1000).optional(),
  documentId: z.string().uuid().optional().nullable(),
});

function toMgDl(value: number, unit: string) {
  return unit === "mmol/L" ? value * 18.0182 : value;
}

export async function recordMetric(tx: Tx, actor: Actor, patientId: string, raw: z.input<typeof metricSchema>, now = new Date()) {
  await requirePermission(tx, actor, "clinical.record");
  const input = metricSchema.parse(raw);
  const meta = METRIC_META[input.metricType];
  if (!meta.units.includes(input.unit)) throw invalid(`Unit must be one of ${meta.units.join(", ")}.`, { unit: "Invalid unit" });
  const normalized = input.metricType.includes("glucose") ? toMgDl(input.value, input.unit) : input.value;
  if (normalized < meta.min || normalized > meta.max) throw invalid(`${meta.label} value looks out of range — please re-check.`, { value: "Out of range" });
  if (input.metricType === "blood_pressure" && !input.value2) throw invalid("Enter both systolic and diastolic values.", { value2: "Required" });
  if (input.measuredAt.getTime() > now.getTime() + 3600_000) throw invalid("Measurement date cannot be in the future.");
  if (input.source !== "patient_reported" && !(await can(tx, actor, "clinical.record"))) throw forbidden();
  const [p] = await tx.select().from(patients).where(eq(patients.id, patientId));
  if (!p) throw notFound();
  const verified = input.source === "clinical_verified" && (await can(tx, actor, "clinical.verify"));
  const [m] = await tx
    .insert(patientMetrics)
    .values({
      patientId, metricType: input.metricType, value: input.value, value2: input.value2 ?? null, unit: input.unit, measuredAt: input.measuredAt,
      source: input.source === "clinical_verified" && !verified ? "patient_reported" : input.source, notes: input.notes ?? null, documentId: input.documentId ?? null,
      recordedBy: actor.id, verifiedBy: verified ? actor.id : null, verifiedAt: verified ? now : null, createdAt: now,
    })
    .returning();
  await audit(tx, actor, { action: "metric.record", entityType: "patient", entityId: patientId, summary: `Recorded ${meta.label} (${m.source.replace("_", " ")}) for ${p.patientCode}` });
  const alerts = await evaluateThresholds(tx, actor, p, m, now);
  return { metric: m, alerts };
}

async function evaluateThresholds(tx: Tx, actor: Actor, p: typeof patients.$inferSelect, m: typeof patientMetrics.$inferSelect, now: Date) {
  const thresholds = await tx.select().from(clinicalAlertThresholds).where(and(eq(clinicalAlertThresholds.metricType, m.metricType), eq(clinicalAlertThresholds.status, "approved")));
  const settings = await getSettings(tx);
  const fired: string[] = [];
  for (const th of thresholds) {
    const v = m.metricType.includes("glucose") ? toMgDl(m.value, m.unit) : m.value;
    const tv = m.metricType.includes("glucose") ? toMgDl(th.value, th.unit) : th.value;
    const hit = th.comparator === "gt" ? v > tv : th.comparator === "gte" ? v >= tv : th.comparator === "lt" ? v < tv : v <= tv;
    if (!hit) continue;
    fired.push(th.message);
    await createEscalation(tx, {
      type: "threshold_alert",
      category: "clinical",
      severity: th.severity,
      ruleCode: "threshold_alert",
      notifyRole: "clinician",
      patientId: p.id,
      reason: `${METRIC_META[m.metricType].label} ${m.value}${m.value2 ? `/${m.value2}` : ""} ${m.unit} (${m.source.replace("_", " ")}) for ${p.fullName} (${p.patientCode}). ${th.message}`,
      protocolSteps: settings.clinical.escalationProtocol,
      details: { metricId: m.id, thresholdId: th.id, approvedBy: th.approvedByName },
      dedupeKey: `threshold:${m.id}:${th.id}`,
      createdBy: actor.id,
    }, now);
  }
  return fired;
}

export async function verifyMetric(tx: Tx, actor: Actor, metricId: string, now = new Date()) {
  await requirePermission(tx, actor, "clinical.verify");
  const [m] = await tx.select().from(patientMetrics).where(eq(patientMetrics.id, metricId));
  if (!m) throw notFound();
  await tx.update(patientMetrics).set({ source: m.source === "lab_report" ? "lab_report" : "clinical_verified", verifiedBy: actor.id, verifiedAt: now }).where(eq(patientMetrics.id, metricId));
  await audit(tx, actor, { action: "metric.verify", entityType: "patient", entityId: m.patientId, summary: `Verified ${METRIC_META[m.metricType].label} record` });
}

export async function metricsForPatient(tx: Tx, patientId: string) {
  return tx
    .select({ m: patientMetrics, recordedByName: users.fullName })
    .from(patientMetrics)
    .leftJoin(users, eq(users.id, patientMetrics.recordedBy))
    .where(eq(patientMetrics.patientId, patientId))
    .orderBy(asc(patientMetrics.measuredAt));
}

export const lifestyleSchema = z.object({
  logDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dietAdherence: z.coerce.number().int().min(1).max(5).optional().nullable(),
  dietNotes: z.string().trim().max(2000).optional(),
  activityMinutes: z.coerce.number().int().min(0).max(1440).optional().nullable(),
  activityNotes: z.string().trim().max(2000).optional(),
  sleepHours: z.coerce.number().min(0).max(24).optional().nullable(),
  sleepQuality: z.coerce.number().int().min(1).max(5).optional().nullable(),
  symptoms: z.string().trim().max(2000).optional(),
  symptomConcerning: z.boolean().default(false),
  severity: z.enum(["high", "critical"]).default("high"),
});

export async function recordLifestyle(tx: Tx, actor: Actor, patientId: string, raw: z.input<typeof lifestyleSchema>, now = new Date()) {
  await requirePermission(tx, actor, "clinical.record");
  const input = lifestyleSchema.parse(raw);
  const [p] = await tx.select().from(patients).where(eq(patients.id, patientId));
  if (!p) throw notFound();
  const settings = await getSettings(tx);
  const keywordHit = input.symptoms ? settings.clinical.concerningSymptomKeywords.find((k) => input.symptoms!.toLowerCase().includes(k)) : undefined;
  const [log] = await tx
    .insert(lifestyleLogs)
    .values({
      patientId, logDate: input.logDate, dietAdherence: input.dietAdherence ?? null, dietNotes: input.dietNotes || null, activityMinutes: input.activityMinutes ?? null,
      activityNotes: input.activityNotes || null, sleepHours: input.sleepHours ?? null, sleepQuality: input.sleepQuality ?? null, symptoms: input.symptoms || null,
      symptomConcerning: input.symptomConcerning || Boolean(keywordHit), source: "patient_reported", recordedBy: actor.id, createdAt: now,
    })
    .returning();
  let escalated = false;
  if (input.symptomConcerning || keywordHit) {
    // Flag for clinician review only — no automated diagnosis.
    await createEscalation(tx, {
      type: "clinical_concern",
      category: "clinical",
      severity: input.symptomConcerning ? input.severity : "high",
      ruleCode: "clinical_concern",
      notifyRole: "clinician",
      patientId,
      reason: `Patient-reported symptom for ${p.fullName} (${p.patientCode}): "${input.symptoms}"${keywordHit && !input.symptomConcerning ? ` (matched keyword "${keywordHit}")` : ""}`,
      protocolSteps: settings.clinical.escalationProtocol,
      dedupeKey: `lifestyle_concern:${log.id}`,
      createdBy: actor.id,
    }, now);
    escalated = true;
  }
  await audit(tx, actor, { action: "lifestyle.record", entityType: "patient", entityId: patientId, summary: `Recorded lifestyle log for ${p.patientCode}${escalated ? " (clinical flag raised)" : ""}` });
  return { log, escalated };
}

export async function lifestyleForPatient(tx: Tx, patientId: string) {
  return tx.select().from(lifestyleLogs).where(eq(lifestyleLogs.patientId, patientId)).orderBy(desc(lifestyleLogs.logDate)).limit(60);
}

export const medicationSchema = z.object({
  name: z.string().trim().min(2).max(120),
  dosage: z.string().trim().max(100).optional(),
  frequency: z.string().trim().max(100).optional(),
  prescribedBy: z.string().trim().max(120).optional(),
  startDate: z.string().optional().transform((v) => v || undefined),
  source: z.enum(["patient_reported", "clinical_verified"]).default("patient_reported"),
  notes: z.string().trim().max(1000).optional(),
});

/** Medication list is recorded as reported/prescribed. This app never suggests or applies medication changes. */
export async function addMedication(tx: Tx, actor: Actor, patientId: string, raw: z.input<typeof medicationSchema>, now = new Date()) {
  await requirePermission(tx, actor, "patients.update_clinical");
  const input = medicationSchema.parse(raw);
  const [p] = await tx.select().from(patients).where(eq(patients.id, patientId));
  if (!p) throw notFound();
  const verified = input.source === "clinical_verified" && (await can(tx, actor, "clinical.verify"));
  const [m] = await tx
    .insert(patientMedications)
    .values({ patientId, name: input.name, dosage: input.dosage ?? null, frequency: input.frequency ?? null, prescribedBy: input.prescribedBy ?? null, startDate: input.startDate ?? null, source: verified ? "clinical_verified" : "patient_reported", notes: input.notes ?? null, recordedBy: actor.id, createdAt: now, updatedAt: now })
    .returning();
  await audit(tx, actor, { action: "medication.add", entityType: "patient", entityId: patientId, summary: `Recorded medication "${input.name}" for ${p.patientCode}` });
  return m;
}

export async function updateMedicationStatus(tx: Tx, actor: Actor, medicationId: string, status: "active" | "stopped_by_physician", note: string, now = new Date()) {
  await requirePermission(tx, actor, "patients.update_clinical");
  if (status === "stopped_by_physician" && note.trim().length < 5) throw invalid("Record which physician stopped the medication and when.");
  const [m] = await tx.select().from(patientMedications).where(eq(patientMedications.id, medicationId));
  if (!m) throw notFound();
  await tx.update(patientMedications).set({ status, notes: note ? `${m.notes ? m.notes + "\n" : ""}${note}` : m.notes, endDate: status === "stopped_by_physician" ? now.toISOString().slice(0, 10) : null, updatedAt: now }).where(eq(patientMedications.id, medicationId));
  await audit(tx, actor, { action: "medication.status", entityType: "patient", entityId: m.patientId, summary: `Medication "${m.name}" marked ${status.replace(/_/g, " ")} (as instructed by physician)` });
}

export async function medicationsForPatient(tx: Tx, patientId: string) {
  return tx.select().from(patientMedications).where(eq(patientMedications.patientId, patientId)).orderBy(desc(patientMedications.createdAt));
}
