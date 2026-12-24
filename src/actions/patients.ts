"use server";
import { run } from "./run";
import { createPatient, DuplicateFoundError, erasePatient, recordConsent, resolveDuplicateReview, updatePatientAdmin, updatePatientClinical, type PatientInput } from "@/server/services/patients";
import { assignPatient } from "@/server/services/assignment";
import { addMedication, recordLifestyle, recordMetric, updateMedicationStatus, verifyMetric } from "@/server/services/health";
import { endJourney, startNextCycle } from "@/server/services/journeys";
import { commitImport, previewImport } from "@/server/services/imports";
import { requirePermission } from "@/server/auth/permissions";
import { getActor } from "@/server/auth/session";
import { toActionError, type ActionResult } from "@/server/errors";
import { fromLocalInput } from "@/lib/time";
import { revalidatePath } from "next/cache";
import { withActor } from "@/server/db";

type CreateResult = { id?: string; patientCode?: string; tasksCreated?: number; assigned?: boolean; duplicates?: { id: string; patientCode: string; fullName: string; reasons: string[] }[] };

export async function createPatientAction(input: PatientInput): Promise<ActionResult<CreateResult>> {
  const actor = await getActor();
  if (!actor) return { ok: false, error: "Session expired." };
  try {
    const res = await withActor(actor, (tx) => createPatient(tx, actor, input));
    revalidatePath("/", "layout");
    return { ok: true, data: { id: res.patient.id, patientCode: res.patient.patientCode, tasksCreated: res.tasksCreated, assigned: Boolean(res.assignedTo) } };
  } catch (e) {
    if (e instanceof DuplicateFoundError) return { ok: true, data: { duplicates: e.matches } };
    return toActionError(e);
  }
}

export async function assignPatientAction(patientId: string, nutritionistId: string, reason: string, handoverNote?: string) {
  return run((tx, a) => assignPatient(tx, a, { patientId, nutritionistId: nutritionistId as "auto", reason, handoverNote }).then(() => null), "Assignment saved — nutritionist notified");
}
export async function updateAdminDetailsAction(patientId: string, input: Record<string, unknown>) {
  return run((tx, a) => updatePatientAdmin(tx, a, patientId, input).then(() => null), "Details updated");
}
export async function updateClinicalDetailsAction(patientId: string, input: Record<string, unknown>) {
  return run((tx, a) => updatePatientClinical(tx, a, patientId, input).then(() => null), "Care plan details updated");
}
export async function recordConsentAction(patientId: string, input: { purpose: string; status: "granted" | "withdrawn" | "pending"; capturedVia: string; notes?: string }) {
  return run((tx, a) => recordConsent(tx, a, patientId, input).then(() => null), "Consent recorded");
}
export async function recordMetricAction(patientId: string, input: { metricType: string; value: number; value2?: number | null; unit: string; measuredAt: string; source: string; notes?: string }) {
  return run(async (tx, a) => {
    const res = await recordMetric(tx, a, patientId, { ...input, measuredAt: fromLocalInput(input.measuredAt) ?? new Date() } as never);
    return { alerts: res.alerts };
  });
}
export async function verifyMetricAction(metricId: string) {
  return run((tx, a) => verifyMetric(tx, a, metricId).then(() => null), "Marked as clinically verified");
}
export async function recordLifestyleAction(patientId: string, input: Record<string, unknown>) {
  return run(async (tx, a) => (await recordLifestyle(tx, a, patientId, input as never)).escalated);
}
export async function addMedicationAction(patientId: string, input: Record<string, unknown>) {
  return run((tx, a) => addMedication(tx, a, patientId, input as never).then(() => null), "Medication recorded (as reported / prescribed)");
}
export async function medicationStatusAction(medicationId: string, status: "active" | "stopped_by_physician", note: string) {
  return run((tx, a) => updateMedicationStatus(tx, a, medicationId, status, note).then(() => null), "Medication updated");
}
export async function nextCycleAction(patientId: string, mode: "repeat" | "transition", templateId?: string) {
  return run(async (tx, a) => {
    await requirePermission(tx, a, "journeys.manage");
    const r = await startNextCycle(tx, a, patientId, { mode, templateId });
    return r.createdTasks;
  }, "New journey cycle started");
}
export async function endJourneyAction(patientId: string, reason: string) {
  return run(async (tx, a) => {
    await requirePermission(tx, a, "journeys.manage");
    await endJourney(tx, a, patientId, reason);
    return null;
  }, "Journey closed");
}
export async function erasePatientAction(patientId: string, reason: string) {
  return run((tx, a) => erasePatient(tx, a, patientId, reason).then(() => null), "Patient record anonymised");
}
export async function previewImportAction(csv: string) {
  return run((tx, a) => previewImport(tx, a, csv).then((rows) => rows.map((r) => ({ line: r.line, status: r.status, name: r.name, message: r.message }))));
}
export async function commitImportAction(csv: string): Promise<ActionResult<Awaited<ReturnType<typeof commitImport>>>> {
  const actor = await getActor();
  if (!actor) return { ok: false, error: "Session expired." };
  try {
    const res = await commitImport(actor, csv);
    revalidatePath("/", "layout");
    return { ok: true, data: res };
  } catch (e) {
    return toActionError(e);
  }
}
export async function resolveDuplicateAction(reviewId: string, decision: "created_new" | "dismissed" | "merged", note: string) {
  return run((tx, a) => resolveDuplicateReview(tx, a, reviewId, decision, note), "Duplicate review resolved");
}
