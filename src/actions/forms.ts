"use server";
/**
 * Form-shaped server actions used by <FormDialog>. Each receives a values record from
 * the client; ids are bound on the server (`action.bind(null, id)`), never trusted from
 * hidden inputs. All validation and authorisation happens in the service layer.
 */
import { run } from "./run";
import type { FieldValue } from "@/components/form-dialog";
import { fmtDateTime, fromLocalInput } from "@/lib/time";
import { invalid } from "@/server/errors";
import { assignPatient } from "@/server/services/assignment";
import { recordConsent, updatePatientAdmin, updatePatientClinical, erasePatient } from "@/server/services/patients";
import { addMedication, recordLifestyle, recordMetric, updateMedicationStatus } from "@/server/services/health";
import { createAdhocTask, scheduleConsultation } from "@/server/services/tasks";
import { endJourney, startNextCycle } from "@/server/services/journeys";
import { requirePermission } from "@/server/auth/permissions";
import { bulkSetReviewCalls, setReviewCallSchedule } from "@/server/services/review-calls";

type V = Record<string, FieldValue>;
const s = (v: FieldValue | undefined) => (typeof v === "string" ? v.trim() : "");
const b = (v: FieldValue | undefined) => v === true;
const dt = (v: FieldValue | undefined, field: string) => {
  const d = fromLocalInput(s(v));
  if (!d) throw invalid("Enter a valid date and time", { [field]: "Required" });
  return d;
};

export async function assignForm(patientId: string, v: V) {
  return run((tx, a) => assignPatient(tx, a, { patientId, nutritionistId: s(v.nutritionistId) as "auto", reason: s(v.reason) || "Assigned", handoverNote: s(v.handoverNote) || undefined }).then(() => null), "Assignment saved — nutritionist notified");
}
export async function editAdminForm(patientId: string, v: V) {
  return run((tx, a) => updatePatientAdmin(tx, a, patientId, {
    fullName: s(v.fullName), phone: s(v.phone), email: s(v.email), dateOfBirth: s(v.dateOfBirth) || undefined, age: s(v.age) || undefined, gender: s(v.gender) || undefined,
    city: s(v.city) || undefined, state: s(v.state) || undefined, preferredLanguage: s(v.preferredLanguage) || undefined, occupation: s(v.occupation) || undefined,
    emergencyName: s(v.emergencyName) || undefined, emergencyRelation: s(v.emergencyRelation) || undefined, emergencyPhone: s(v.emergencyPhone) || undefined,
    channels: Array.isArray(v.channels) ? v.channels : [], preferredTime: s(v.preferredTime) || undefined,
  }).then(() => null), "Details updated");
}
export async function editClinicalForm(patientId: string, v: V) {
  return run((tx, a) => updatePatientClinical(tx, a, patientId, { dietaryPreference: s(v.dietaryPreference) || undefined, goals: s(v.goals).split("\n").map((g) => g.trim()).filter(Boolean), healthConditions: s(v.healthConditions) || undefined, clinicianNotes: s(v.clinicianNotes) || undefined }).then(() => null), "Care plan details updated");
}
export async function consentForm(patientId: string, v: V) {
  return run((tx, a) => recordConsent(tx, a, patientId, { purpose: s(v.purpose), status: s(v.status) as "granted", capturedVia: s(v.capturedVia), notes: s(v.notes) || undefined }).then(() => null), "Consent recorded");
}
export async function consultationForm(patientId: string, v: V) {
  return run((tx, a) => scheduleConsultation(tx, a, { patientId, consultationType: s(v.consultationType), scheduledAt: dt(v.scheduledAt, "scheduledAt"), mode: s(v.mode) as "video_call", durationMinutes: Number(s(v.durationMinutes) || 30), linkToTaskId: s(v.linkToTaskId) || undefined, notes: s(v.notes) || undefined }).then(() => null), "Consultation scheduled — nutritionist notified");
}
export async function adhocForm(patientId: string, v: V) {
  return run((tx, a) => createAdhocTask(tx, a, { patientId, title: s(v.title), description: s(v.description) || undefined, scheduledAt: dt(v.scheduledAt, "scheduledAt"), priority: (s(v.priority) || "normal") as "normal" }).then(() => null), "Follow-up task created");
}
export async function metricForm(patientId: string, v: V) {
  return run(async (tx, a) => {
    const r = await recordMetric(tx, a, patientId, { metricType: s(v.metricType) as "hba1c", value: Number(s(v.value)), value2: s(v.value2) ? Number(s(v.value2)) : null, unit: s(v.unit), measuredAt: dt(v.measuredAt, "measuredAt"), source: s(v.source) as "patient_reported", notes: s(v.notes) || undefined });
    return r.alerts;
  }, "Reading recorded");
}
export async function lifestyleForm(patientId: string, v: V) {
  return run((tx, a) => recordLifestyle(tx, a, patientId, {
    logDate: s(v.logDate), dietAdherence: s(v.dietAdherence) ? Number(s(v.dietAdherence)) : null, dietNotes: s(v.dietNotes) || undefined, activityMinutes: s(v.activityMinutes) ? Number(s(v.activityMinutes)) : null,
    activityNotes: s(v.activityNotes) || undefined, sleepHours: s(v.sleepHours) ? Number(s(v.sleepHours)) : null, sleepQuality: s(v.sleepQuality) ? Number(s(v.sleepQuality)) : null,
    symptoms: s(v.symptoms) || undefined, symptomConcerning: b(v.symptomConcerning), severity: (s(v.severity) || "high") as "high",
  }).then((r) => r.escalated), "Lifestyle log recorded");
}
export async function medicationForm(patientId: string, v: V) {
  return run((tx, a) => addMedication(tx, a, patientId, { name: s(v.name), dosage: s(v.dosage) || undefined, frequency: s(v.frequency) || undefined, prescribedBy: s(v.prescribedBy) || undefined, startDate: s(v.startDate) || undefined, source: (s(v.source) || "patient_reported") as "patient_reported", notes: s(v.notes) || undefined }).then(() => null), "Medication recorded");
}
export async function medicationStopForm(medicationId: string, v: V) {
  return run((tx, a) => updateMedicationStatus(tx, a, medicationId, "stopped_by_physician", s(v.note)).then(() => null), "Medication marked as stopped by physician");
}
export async function nextCycleForm(patientId: string, v: V) {
  return run(async (tx, a) => {
    await requirePermission(tx, a, "journeys.manage");
    const mode = s(v.mode) as "repeat" | "transition";
    return (await startNextCycle(tx, a, patientId, { mode, templateId: mode === "transition" ? s(v.templateId) : undefined })).createdTasks;
  }, "New journey cycle started");
}
export async function endJourneyForm(patientId: string, v: V) {
  return run(async (tx, a) => {
    await requirePermission(tx, a, "journeys.manage");
    await endJourney(tx, a, patientId, s(v.reason));
    return null;
  }, "Journey cycle closed");
}
export async function eraseForm(patientId: string, v: V) {
  return run((tx, a) => {
    if (s(v.confirm) !== "ERASE") throw invalid("Type ERASE to confirm.", { confirm: "Type ERASE" });
    return erasePatient(tx, a, patientId, s(v.reason)).then(() => null);
  }, "Patient anonymised");
}
export async function reviewCallForm(patientId: string, v: V) {
  const every = s(v.everyDays);
  const res = await run((tx, a) => setReviewCallSchedule(tx, a, patientId, { everyDays: every && every !== "off" ? Number(every) : null, startDate: s(v.startDate) || null }));
  if (res.ok) res.message = !res.data.changed ? "No change" : res.data.next ? `Review calls saved — next call ${fmtDateTime(res.data.next.scheduledAt)}` : every && every !== "off" ? "Review calls saved — the next call will be created when its date comes within the membership" : "Review calls stopped";
  return res;
}
export async function bulkReviewCallsForm(v: V) {
  const res = await run((tx, a) => bulkSetReviewCalls(tx, a, { joinedFrom: s(v.joinedFrom), joinedTo: s(v.joinedTo), everyDays: Number(s(v.everyDays) || 15), overwrite: b(v.overwrite) }));
  if (res.ok) res.message = res.data.matched === 0 ? "No active patients joined in that period" : `Review calls set for ${res.data.updated} patient(s)${res.data.skipped ? `, ${res.data.skipped} already had a review cycle (left unchanged)` : ""}`;
  return res;
}
