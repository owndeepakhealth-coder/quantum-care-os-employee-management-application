"use server";
import { run } from "./run";
import type { FieldValue } from "@/components/form-dialog";
import { invalid } from "@/server/errors";
import { fromLocalInput, zoned, addDaysStr, todayStr } from "@/lib/time";
import { markRead, savePreferences, snooze } from "@/server/services/notifications";
import { acknowledgeEscalation, reassignEscalation, recordEscalationAction, resolveEscalation } from "@/server/services/escalations";
import { approveRedemption, markFailed, markPaid, markProcessing, rejectRedemption, requestClarification, requestRedemption, respondClarification, startReview } from "@/server/services/redemptions";
import { decideAppeal, decideRecognition, manualAdjustment, nominateRecognition, verifyLedger } from "@/server/services/rewards";
import { createEmployee, decideLeave, requestLeave, resetEmployeePassword, saveTeam, unlockEmployee, updateEmployee } from "@/server/services/team";
import { sendMessage, startConversation } from "@/server/services/collaboration";
import { ensureCalendarToken } from "@/server/services/calendar";
import { requirePermission } from "@/server/auth/permissions";
import { randomToken } from "@/server/crypto";

type V = Record<string, FieldValue>;
const s = (v: FieldValue | undefined) => (typeof v === "string" ? v.trim() : "");
const b = (v: FieldValue | undefined) => v === true;

// ── Notifications ──
export async function markReadAction(ids: string[] | "all") {
  return run((tx, a) => markRead(tx, a, ids).then(() => null));
}
export async function snoozeAction(id: string, preset: "1h" | "3h" | "tomorrow") {
  const until = preset === "1h" ? new Date(Date.now() + 3600_000) : preset === "3h" ? new Date(Date.now() + 3 * 3600_000) : zoned(addDaysStr(todayStr(), 1), "09:00");
  return run((tx, a) => snooze(tx, a, id, until).then(() => null), "Snoozed — the task itself is unchanged");
}
export async function savePreferencesAction(v: V) {
  return run((tx, a) => savePreferences(tx, a, {
    push: b(v.push), email: b(v.email), whatsapp: b(v.whatsapp), remind24h: b(v.remind24h), remind1h: b(v.remind1h), remindAtTime: b(v.remindAtTime),
    quietHoursStart: s(v.quietHoursStart) || null, quietHoursEnd: s(v.quietHoursEnd) || null,
  }).then(() => null), "Notification preferences saved");
}

// ── Escalations ──
export async function ackEscalationAction(id: string) {
  return run((tx, a) => acknowledgeEscalation(tx, a, id).then(() => null), "Acknowledged");
}
export async function escalationActionForm(id: string, v: V) {
  return run((tx, a) => recordEscalationAction(tx, a, id, s(v.action)).then(() => null), "Action recorded");
}
export async function resolveEscalationForm(id: string, v: V) {
  return run((tx, a) => resolveEscalation(tx, a, id, s(v.resolution)).then(() => null), "Escalation resolved");
}
export async function reassignEscalationForm(id: string, v: V) {
  return run((tx, a) => reassignEscalation(tx, a, id, s(v.ownerId)).then(() => null), "Escalation reassigned");
}

// ── Wallet & redemptions ──
export async function redeemForm(v: V) {
  return run((tx, a) => requestRedemption(tx, a, { amountRupees: Number(s(v.amountRupees)), note: s(v.note) || undefined, idempotencyKey: s(v.idempotencyKey) || randomToken(12) }).then((r) => r.request.requestCode), "Redemption requested — points reserved");
}
export async function clarificationResponseForm(id: string, v: V) {
  return run((tx, a) => respondClarification(tx, a, id, s(v.response)).then(() => null), "Response sent");
}
export async function startReviewAction(id: string) {
  return run((tx, a) => startReview(tx, a, id).then(() => null), "Marked under review");
}
export async function clarifyForm(id: string, v: V) {
  return run((tx, a) => requestClarification(tx, a, id, s(v.question)).then(() => null), "Clarification requested");
}
export async function approveForm(id: string, v: V) {
  return run((tx, a) => approveRedemption(tx, a, id, { note: s(v.note) || undefined, overrideBudget: b(v.overrideBudget) }).then(() => null), "Redemption approved");
}
export async function rejectForm(id: string, v: V) {
  return run((tx, a) => rejectRedemption(tx, a, id, s(v.reason)).then(() => null), "Redemption rejected — points released");
}
export async function processingForm(id: string, v: V) {
  return run((tx, a) => markProcessing(tx, a, id, s(v.method)).then(() => null), "Marked as processing");
}
export async function paidForm(id: string, v: V) {
  const paidAt = fromLocalInput(s(v.paidAt));
  if (!paidAt) return { ok: false as const, error: "Enter the payment date", fieldErrors: { paidAt: "Required" } };
  return run((tx, a) => markPaid(tx, a, id, { method: s(v.method) as "upi", paymentReference: s(v.paymentReference), paidAt }).then(() => null), "Payout recorded — points redeemed");
}
export async function failedForm(id: string, v: V) {
  return run((tx, a) => markFailed(tx, a, id, s(v.reason)).then(() => null), "Marked as failed");
}
export async function adjustmentForm(v: V) {
  return run((tx, a) => manualAdjustment(tx, a, { employeeId: s(v.employeeId), points: Number(s(v.points)), reason: s(v.reason), requestId: s(v.requestId) || randomToken(12) }).then(() => null), "Adjustment posted to the ledger");
}
export async function verifyLedgerAction() {
  return run(async (tx, a) => {
    await requirePermission(tx, a, "rewards.approve_redemptions");
    return verifyLedger(tx);
  });
}

// ── Recognition & appeals ──
export async function nominateForm(v: V) {
  return run((tx, a) => nominateRecognition(tx, a, { employeeId: s(v.employeeId), note: s(v.note) }).then(() => null), "Recognition submitted");
}
export async function recognitionDecisionForm(id: string, v: V) {
  return run((tx, a) => decideRecognition(tx, a, id, s(v.decision) as "approved", s(v.note)).then(() => null), "Decision recorded");
}
export async function appealDecisionForm(id: string, v: V) {
  return run((tx, a) => decideAppeal(tx, a, id, { decision: s(v.decision) as "upheld", note: s(v.note), points: s(v.points) ? Number(s(v.points)) : undefined }).then(() => null), "Appeal decided");
}

// ── Team ──
export async function createEmployeeForm(v: V) {
  return run((tx, a) => createEmployee(tx, a, {
    fullName: s(v.fullName), email: s(v.email), role: s(v.role) as "nutritionist", employeeCode: s(v.employeeCode), designation: s(v.designation) || undefined, phone: s(v.phone) || undefined,
    teamId: s(v.teamId) || null, maxPatients: Number(s(v.maxPatients) || 40), isClinician: b(v.isClinician), isOperationsLead: b(v.isOperationsLead), temporaryPassword: s(v.temporaryPassword),
  }).then(() => null), "Employee account created — they must change the password at first sign-in");
}
export async function updateEmployeeForm(userId: string, v: V) {
  return run((tx, a) => updateEmployee(tx, a, {
    userId, role: s(v.role) as "nutritionist", teamId: s(v.teamId) || null, designation: s(v.designation) || undefined, maxPatients: Number(s(v.maxPatients) || 0),
    isClinician: b(v.isClinician), isOperationsLead: b(v.isOperationsLead), acceptsNewPatients: b(v.acceptsNewPatients), isActive: b(v.isActive),
    workingDays: Array.isArray(v.workingDays) && v.workingDays.length ? v.workingDays.map(Number) : undefined, workStart: s(v.workStart) || undefined, workEnd: s(v.workEnd) || undefined,
  }).then(() => null), "Employee updated");
}
export async function resetPasswordForm(userId: string, v: V) {
  return run((tx, a) => resetEmployeePassword(tx, a, userId, s(v.temporaryPassword)).then(() => null), "Temporary password set; sessions revoked");
}
export async function unlockEmployeeAction(userId: string) {
  return run((tx, a) => unlockEmployee(tx, a, userId).then(() => null), "Account unlocked — they can sign in again now");
}
export async function teamForm(id: string | null, v: V) {
  return run((tx, a) => saveTeam(tx, a, { id: id ?? undefined, name: s(v.name), description: s(v.description) || undefined, leaderId: s(v.leaderId) || null }).then(() => null), "Team saved");
}
export async function leaveForm(v: V) {
  return run((tx, a) => requestLeave(tx, a, { startDate: s(v.startDate), endDate: s(v.endDate), leaveType: s(v.leaveType) as "casual", reason: s(v.reason) || undefined, employeeId: s(v.employeeId) || undefined }).then(() => null), "Leave saved");
}
export async function decideLeaveAction(id: string, decision: "approved" | "rejected") {
  return run((tx, a) => decideLeave(tx, a, id, decision).then(() => null), `Leave ${decision}`);
}

// ── Messages ──
export async function newConversationForm(v: V) {
  return run((tx, a) => {
    const ids = Array.isArray(v.participants) ? v.participants : [s(v.participants)].filter(Boolean);
    if (!ids.length) throw invalid("Choose at least one colleague.", { participants: "Required" });
    return startConversation(tx, a, ids, s(v.title) || null, s(v.message));
  }, "Message sent");
}
export async function sendMessageAction(conversationId: string, body: string) {
  return run((tx, a) => sendMessage(tx, a, conversationId, body).then(() => null));
}

// ── Calendar ──
export async function rotateCalendarTokenAction() {
  return run((tx, a) => ensureCalendarToken(tx, a, true), "Calendar link regenerated — the old link stops working");
}
