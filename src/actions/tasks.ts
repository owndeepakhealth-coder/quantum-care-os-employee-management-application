"use server";
import { run } from "./run";
import { fromLocalInput } from "@/lib/time";
import { invalid } from "@/server/errors";
import { cancelTask, completeTask, createAdhocTask, escalateTask, markNotApplicable, reassignTask, rescheduleTask, scheduleConsultation, startTask, verifyTask, type OutcomeInput } from "@/server/services/tasks";
import { fileAppeal } from "@/server/services/rewards";
import { addComment } from "@/server/services/collaboration";

const local = (v: string | null | undefined, field: string) => {
  if (!v) return null;
  const d = fromLocalInput(v);
  if (!d) throw invalid("Invalid date/time", { [field]: "Invalid date/time" });
  return d;
};

export async function startTaskAction(taskId: string) {
  return run((tx, a) => startTask(tx, a, taskId).then(() => null), "Task started");
}

export type OutcomeForm = Omit<OutcomeInput, "contactAt" | "nextFollowUpAt"> & { contactAt: string; nextFollowUpAt?: string | null };

export async function completeTaskAction(taskId: string, form: OutcomeForm) {
  return run(async (tx, a) => {
    const res = await completeTask(tx, a, taskId, { ...form, contactAt: local(form.contactAt, "contactAt") ?? new Date(), nextFollowUpAt: local(form.nextFollowUpAt, "nextFollowUpAt") });
    return { status: res.status, onTime: res.onTime, awards: res.awards, flags: res.flags, retryTaskId: res.retryTaskId ?? null, escalationId: res.escalationId ?? null, followUpTaskId: res.followUpTaskId ?? null, markedNotAvailable: res.markedNotAvailable ?? [], reviewAlreadyOpen: res.reviewAlreadyOpen ?? false };
  });
}

export async function rescheduleTaskAction(taskId: string, form: { scheduledAt: string; reasonCategory: "patient_request" | "clinical_reason" | "employee_unavailable" | "other"; note: string }) {
  return run((tx, a) => rescheduleTask(tx, a, taskId, { ...form, scheduledAt: local(form.scheduledAt, "scheduledAt")! }).then(() => null), "Task rescheduled — reminders updated");
}

export async function escalateTaskAction(taskId: string, form: { reason: string; severity: "low" | "medium" | "high" | "critical"; clinical: boolean }) {
  return run((tx, a) => escalateTask(tx, a, taskId, form).then((e) => e?.id ?? null), "Escalated — the owner has been notified");
}

export async function notApplicableAction(taskId: string, reason: string) {
  return run((tx, a) => markNotApplicable(tx, a, taskId, reason).then(() => null), "Marked not applicable");
}

export async function reassignTaskAction(taskId: string, assigneeId: string, reason: string) {
  return run((tx, a) => reassignTask(tx, a, taskId, assigneeId, reason).then(() => null), "Task reassigned");
}

export async function cancelTaskAction(taskId: string, reason: string) {
  return run((tx, a) => cancelTask(tx, a, taskId, reason).then(() => null), "Task cancelled");
}

export async function verifyTaskAction(taskId: string, form: { decision: "approved" | "rejected"; note: string; documentationScore?: number }) {
  return run((tx, a) => verifyTask(tx, a, taskId, form).then(() => null), form.decision === "approved" ? "Evidence approved — points confirmed" : "Evidence rejected — employee notified");
}

export async function createAdhocTaskAction(form: { patientId: string; title: string; description?: string; scheduledAt: string; priority: "low" | "normal" | "high" | "urgent"; assigneeId?: string }) {
  return run((tx, a) => createAdhocTask(tx, a, { ...form, scheduledAt: local(form.scheduledAt, "scheduledAt")! }).then((t) => t.id), "Follow-up task created");
}

export async function scheduleConsultationAction(form: { patientId: string; consultationType: string; scheduledAt: string; mode: "phone_call" | "whatsapp" | "video_call" | "in_person"; durationMinutes: number; linkToTaskId?: string; notes?: string }) {
  return run((tx, a) => scheduleConsultation(tx, a, { ...form, linkToTaskId: form.linkToTaskId || undefined, scheduledAt: local(form.scheduledAt, "scheduledAt")! }).then((c) => c.id), "Consultation scheduled — nutritionist notified");
}

export async function addCommentAction(input: { entityType: "patient" | "task" | "escalation"; entityId: string; patientId: string | null; body: string; kind?: "note" | "handover" | "comment" }) {
  return run(async (tx, a) => {
    const r = await addComment(tx, a, input);
    return { blocked: r.blocked };
  });
}

export async function fileAppealAction(taskId: string, reason: string) {
  return run((tx, a) => fileAppeal(tx, a, { taskId, reason }).then(() => null), "Appeal submitted to the Super Admin");
}
