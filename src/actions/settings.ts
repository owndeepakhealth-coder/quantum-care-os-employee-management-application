"use server";
import { run } from "./run";
import type { FieldValue } from "@/components/form-dialog";
import { invalid } from "@/server/errors";
import { createTemplate, publishTemplateVersion, saveEscalationRule, savePlan, saveRuleVersion, saveSettings, saveTaskType, saveTemplateVersion, saveThreshold, setRolePermission, setThresholdStatus } from "@/server/services/config";
import { getSettings } from "@/server/settings";
import { requirePermission } from "@/server/auth/permissions";
import { retryWebhookEvent } from "@/server/services/integrations/ghl";
import { runTick } from "@/server/jobs/scheduler";
import type { Role } from "@/server/db";
import type { TemplateDefinition } from "@/server/db/schema";

type V = Record<string, FieldValue>;
const s = (v: FieldValue | undefined) => (typeof v === "string" ? v.trim() : "");
const n = (v: FieldValue | undefined, field: string, min = 0, max = 1_000_000_000) => {
  const x = Number(s(v));
  if (!Number.isFinite(x) || x < min || x > max) throw invalid(`Enter a number between ${min} and ${max}`, { [field]: "Invalid number" });
  return x;
};
const b = (v: FieldValue | undefined) => v === true;
const lines = (v: FieldValue | undefined) => s(v).split("\n").map((l) => l.trim()).filter(Boolean);
const hhmm = (v: FieldValue | undefined, field: string) => {
  const x = s(v);
  if (!/^\d{2}:\d{2}$/.test(x)) throw invalid("Use HH:mm", { [field]: "Use HH:mm" });
  return x;
};

const workingDaysField = (v: unknown) => {
  const days = (Array.isArray(v) ? v : []).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  if (!days.length) throw invalid("Choose at least one working day.", { days: "Choose at least one working day" });
  return days;
};

export async function orgSettingsForm(v: V) {
  return run(async (tx, a) => {
    const cur = await getSettings(tx);
    await saveSettings(tx, a, "org", { ...cur.org, name: s(v.name) || cur.org.name, workingHours: { days: workingDaysField(v.days), start: hhmm(v.start, "start"), end: hhmm(v.end, "end") }, noRecentContactDays: n(v.noRecentContactDays, "noRecentContactDays", 1, 90), renewalWindowDays: n(v.renewalWindowDays, "renewalWindowDays", 1, 120) });
    return null;
  }, "Organisation settings saved");
}
export async function reminderSettingsForm(v: V) {
  return run(async (tx, a) => {
    const cur = await getSettings(tx);
    await saveSettings(tx, a, "reminders", { ...cur.reminders, before24h: b(v.before24h), before1h: b(v.before1h), atTime: b(v.atTime), overdueGraceMinutes: n(v.overdueGraceMinutes, "overdueGraceMinutes", 0, 1440), deliveryMaxAttempts: n(v.deliveryMaxAttempts, "deliveryMaxAttempts", 1, 10) });
    await saveSettings(tx, a, "sla", { ...cur.sla, onboardingHours: n(v.onboardingHours, "onboardingHours", 4, 336), assignmentWorkingHours: n(v.assignmentWorkingHours, "assignmentWorkingHours", 1, 72), maxUnreachableAttempts: n(v.maxUnreachableAttempts, "maxUnreachableAttempts", 1, 10), retryAfterHours: n(v.retryAfterHours, "retryAfterHours", 1, 168) });
    return null;
  }, "Reminder & SLA settings saved");
}
export async function rewardSettingsForm(v: V) {
  return run(async (tx, a) => {
    const cur = await getSettings(tx);
    const rupeesPer100 = n(v.rupeesPer100, "rupeesPer100", 1, 100000);
    await saveSettings(tx, a, "rewards", { ...cur.rewards, enabled: b(v.enabled), paisePerPoint: Math.round(rupeesPer100), minRedemptionPoints: n(v.minRedemptionPoints, "minRedemptionPoints", 1, 1_000_000), monthlyBudgetPaise: Math.round(n(v.monthlyBudgetRupees, "monthlyBudgetRupees", 0, 100_000_000) * 100), globalDailyCap: n(v.globalDailyCap, "globalDailyCap", 1, 10000), earlyCompletionWindowHours: n(v.earlyCompletionWindowHours, "earlyCompletionWindowHours", 0, 168), onTimeGraceMinutes: n(v.onTimeGraceMinutes, "onTimeGraceMinutes", 0, 1440) });
    return null;
  }, "Reward settings saved — applies to new activity only");
}
export async function fraudSettingsForm(v: V) {
  return run(async (tx, a) => {
    const cur = await getSettings(tx);
    await saveSettings(tx, a, "fraud", { ...cur.fraud, minMinutesStartToComplete: n(v.minMinutesStartToComplete, "a", 0, 120), minConsultationMinutes: n(v.minConsultationMinutes, "b", 0, 120), burstWindowMinutes: n(v.burstWindowMinutes, "c", 1, 240), burstMaxCompletions: n(v.burstMaxCompletions, "d", 1, 100), duplicateSummaryLookback: n(v.duplicateSummaryLookback, "e", 0, 500), backdatedContactHours: n(v.backdatedContactHours, "f", 1, 720), maxReschedulesBeforeFlag: n(v.maxReschedulesBeforeFlag, "g", 0, 50) });
    await saveSettings(tx, a, "duplicates", { matchPhone: b(v.matchPhone), matchEmail: b(v.matchEmail), matchNameAndAge: b(v.matchNameAndAge) });
    return null;
  }, "Quality, fraud & duplicate rules saved");
}
export async function clinicalSettingsForm(v: V) {
  return run(async (tx, a) => {
    const cur = await getSettings(tx);
    await saveSettings(tx, a, "clinical", { ...cur.clinical, escalationProtocol: lines(v.escalationProtocol), concerningSymptomKeywords: lines(v.keywords).map((k) => k.toLowerCase()), disclaimer: s(v.disclaimer) || cur.clinical.disclaimer });
    return null;
  }, "Clinical escalation protocol saved");
}
export async function integrationSettingsForm(v: V) {
  return run(async (tx, a) => {
    const cur = await getSettings(tx);
    await saveSettings(tx, a, "integrations", { ...cur.integrations, ghlProductNames: lines(v.productNames), ghlDefaultPlanCode: s(v.defaultPlan) });
    return null;
  }, "Integration settings saved");
}
export async function ruleVersionForm(ruleId: string, v: V) {
  return run((tx, a) => saveRuleVersion(tx, a, {
    ruleId, points: Number(s(v.points)), taskTypes: Array.isArray(v.taskTypes) ? v.taskTypes : [], requireOnTime: b(v.requireOnTime), requireReview: b(v.requireReview),
    dailyCap: s(v.dailyCap) ? Number(s(v.dailyCap)) : null, minCompleteness: s(v.minCompleteness) ? Number(s(v.minCompleteness)) : null,
    effectiveFrom: s(v.effectiveFrom) ? new Date(`${s(v.effectiveFrom)}T00:00:00+05:30`) : undefined, changeNote: s(v.changeNote), isActive: b(v.isActive),
  }).then((x) => x.version), "New rule version saved — earlier awards keep their original version");
}
export async function templateVersionAction(templateId: string, json: string, changeNote: string, publish: boolean) {
  return run((tx, a) => {
    let def: TemplateDefinition;
    try {
      def = JSON.parse(json);
    } catch (e) {
      throw invalid(`Invalid JSON: ${(e as Error).message}`);
    }
    return saveTemplateVersion(tx, a, { templateId, definition: def, changeNote, publish }).then((x) => x.version);
  }, publish ? "New template version published — existing journeys are unchanged" : "Draft version saved");
}
export async function publishTemplateAction(versionId: string) {
  return run((tx, a) => publishTemplateVersion(tx, a, versionId).then(() => null), "Version published");
}
export async function createTemplateForm(v: V) {
  return run((tx, a) => createTemplate(tx, a, { code: s(v.code), name: s(v.name), description: s(v.description), basedOnVersionId: s(v.basedOn) }).then(() => null), "Template created as draft");
}
export async function taskTypeForm(code: string | null, v: V) {
  return run((tx, a) => saveTaskType(tx, a, {
    code: code ?? s(v.code), name: s(v.name), description: s(v.description) || undefined, category: s(v.category) as "clinical", defaultRole: s(v.defaultRole) as "nutritionist",
    defaultDurationMinutes: Number(s(v.defaultDurationMinutes)), difficultyWeight: Number(s(v.difficultyWeight)), minSummaryChars: Number(s(v.minSummaryChars)), requiresContact: b(v.requiresContact), isActive: b(v.isActive),
  }).then(() => null), "Task type saved");
}
export async function escalationRuleForm(code: string, v: V) {
  return run((tx, a) => saveEscalationRule(tx, a, { code, thresholdValue: Number(s(v.thresholdValue)), thresholdUnit: s(v.thresholdUnit), notifyRole: s(v.notifyRole), severity: s(v.severity) as "high", isActive: b(v.isActive) }).then(() => null), "Escalation rule saved");
}
export async function thresholdForm(v: V) {
  return run((tx, a) => saveThreshold(tx, a, { metricType: s(v.metricType) as "hba1c", comparator: s(v.comparator) as "gt", value: Number(s(v.value)), unit: s(v.unit), severity: s(v.severity) as "high", message: s(v.message), approvedByName: s(v.approvedByName) || undefined }).then(() => null), "Threshold saved");
}
export async function thresholdStatusForm(id: string, v: V) {
  return run((tx, a) => setThresholdStatus(tx, a, id, s(v.status) as "approved", s(v.approvedByName) || undefined).then(() => null), "Threshold updated");
}
export async function planForm(id: string | null, v: V) {
  return run((tx, a) => savePlan(tx, a, { id: id ?? undefined, code: s(v.code), name: s(v.name), durationMonths: Number(s(v.durationMonths)), journeyTemplateId: s(v.journeyTemplateId), continuationTemplateId: s(v.continuationTemplateId) || null, priceRupees: s(v.priceRupees) ? Number(s(v.priceRupees)) : null, externalProductNames: lines(v.externalProductNames), isActive: b(v.isActive) }).then(() => null), "Plan saved");
}
export async function setPermissionAction(role: Role, permission: string, granted: boolean) {
  return run((tx, a) => setRolePermission(tx, a, role, permission, granted).then(() => null));
}
export async function retryWebhookAction(eventId: string) {
  return run(async (tx, a) => {
    await requirePermission(tx, a, "integrations.manage");
    return null;
  }).then(async (r) => {
    if (!r.ok) return r;
    try {
      const res = await retryWebhookEvent(eventId);
      return res.httpStatus === 200 ? { ok: true as const, data: null, message: "Event reprocessed" } : { ok: false as const, error: String((res.body as { detail?: string }).detail ?? "Retry failed") };
    } catch (e) {
      return { ok: false as const, error: (e as Error).message };
    }
  });
}
export async function runTickAction() {
  const auth = await run(async (tx, a) => { await requirePermission(tx, a, "integrations.manage"); return null; });
  if (!auth.ok) return auth;
  const res = await runTick(new Date());
  return { ok: true as const, data: res, message: "Scheduler tick completed" };
}
