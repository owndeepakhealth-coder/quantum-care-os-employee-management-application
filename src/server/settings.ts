import { eq } from "drizzle-orm";
import type { Actor, Tx } from "./db";
import { appSettings } from "./db/schema";
import type { WorkingHours } from "@/lib/time";
import { audit } from "./audit";

export type Settings = {
  org: { name: string; timezone: string; workingHours: WorkingHours; noRecentContactDays: number; renewalWindowDays: number };
  reminders: { before24h: boolean; before1h: boolean; atTime: boolean; overdueGraceMinutes: number; escalateAfterMinutes: number; deliveryMaxAttempts: number };
  sla: { onboardingHours: number; assignmentWorkingHours: number; maxUnreachableAttempts: number; retryAfterHours: number };
  rewards: {
    paisePerPoint: number; minRedemptionPoints: number; monthlyBudgetPaise: number; globalDailyCap: number;
    earlyCompletionWindowHours: number; onTimeGraceMinutes: number; enabled: boolean;
  };
  fraud: { minMinutesStartToComplete: number; burstWindowMinutes: number; burstMaxCompletions: number; duplicateSummaryLookback: number; minConsultationMinutes: number; backdatedContactHours: number; maxReschedulesBeforeFlag: number };
  duplicates: { matchPhone: boolean; matchEmail: boolean; matchNameAndAge: boolean };
  clinical: { escalationProtocol: string[]; concerningSymptomKeywords: string[]; disclaimer: string };
  integrations: { ghlProductNames: string[]; ghlDefaultPlanCode: string };
};

export const DEFAULT_SETTINGS: Settings = {
  org: {
    name: "Dr Deepak's Holistic Diabetes Care & Research Centre",
    timezone: "Asia/Kolkata",
    workingHours: { days: [1, 2, 3, 4, 5, 6], start: "09:00", end: "18:00" },
    noRecentContactDays: 10,
    renewalWindowDays: 21,
  },
  reminders: { before24h: true, before1h: true, atTime: true, overdueGraceMinutes: 60, escalateAfterMinutes: 240, deliveryMaxAttempts: 5 },
  sla: { onboardingHours: 48, assignmentWorkingHours: 4, maxUnreachableAttempts: 3, retryAfterHours: 24 },
  rewards: { paisePerPoint: 100, minRedemptionPoints: 500, monthlyBudgetPaise: 50_000_00, globalDailyCap: 200, earlyCompletionWindowHours: 24, onTimeGraceMinutes: 60, enabled: true },
  fraud: { minMinutesStartToComplete: 2, burstWindowMinutes: 10, burstMaxCompletions: 8, duplicateSummaryLookback: 20, minConsultationMinutes: 10, backdatedContactHours: 48, maxReschedulesBeforeFlag: 3 },
  duplicates: { matchPhone: true, matchEmail: true, matchNameAndAge: true },
  clinical: {
    escalationProtocol: [
      "Do not diagnose or advise medication changes. Record the patient's words verbatim.",
      "If the patient reports a medical emergency (e.g. chest pain, breathlessness, confusion, fainting, very low sugar not improving), advise them to contact emergency services or go to the nearest hospital immediately.",
      "Inform the treating physician / designated clinician through this escalation and by phone for critical severity.",
      "Document the advice given, the time, and the clinician who was informed.",
      "Follow up with the patient within the time frame set by the clinician.",
    ],
    concerningSymptomKeywords: ["chest pain", "breathless", "faint", "unconscious", "confusion", "blurred vision", "vomiting", "very low sugar", "hypo", "seizure", "foot ulcer", "wound not healing"],
    disclaimer: "This system records information to support care coordination. It does not diagnose, prescribe, or change medication. All clinical decisions must be made by qualified healthcare professionals.",
  },
  integrations: { ghlProductNames: ["L2 Quantum Membership", "Quantum Membership", "Quantum Membership L2"], ghlDefaultPlanCode: "QM-3M" },
};

type Section = keyof Settings;

export async function getSettings(tx: Tx): Promise<Settings> {
  const rows = await tx.select().from(appSettings);
  const out = structuredClone(DEFAULT_SETTINGS) as Settings;
  for (const r of rows) {
    const k = r.key as Section;
    if (k in out) (out as Record<string, unknown>)[k] = { ...(out[k] as object), ...(r.value as object) };
  }
  return out;
}

export async function updateSettingsSection<K extends Section>(tx: Tx, actor: Actor, key: K, value: Settings[K]) {
  const current = await getSettings(tx);
  const [existing] = await tx.select().from(appSettings).where(eq(appSettings.key, key));
  if (existing) {
    await tx.update(appSettings).set({ value, updatedBy: actor.id, updatedAt: new Date() }).where(eq(appSettings.key, key));
  } else {
    await tx.insert(appSettings).values({ key, value, updatedBy: actor.id });
  }
  await audit(tx, actor, { action: "settings.update", entityType: "settings", entityId: key, summary: `Updated ${key} settings`, before: current[key], after: value });
}
