/**
 * Admin configuration without code changes. Journey templates and reward rules are
 * versioned: editing creates a new version, existing patient journeys and historical
 * ledger entries keep referencing the version they were created with.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Actor, Tx } from "../db";
import {
  clinicalAlertThresholds,
  escalationRules,
  journeyTemplates,
  journeyTemplateVersions,
  membershipPlans,
  rewardRules,
  rewardRuleVersions,
  rolePermissions,
  taskTypes,
  type TemplateDefinition,
} from "../db/schema";
import { invalidatePermissionCache, LOCKED_SUPER_ADMIN, PERMISSIONS, requirePermission, type Permission } from "../auth/permissions";
import { invalid, notFound } from "../errors";
import { audit } from "../audit";
import { validateTemplateDefinition } from "./journeys";
import { getSettings, updateSettingsSection, type Settings } from "../settings";
import type { Role } from "../db";

// ── Journey templates ──
export async function listTemplates(tx: Tx) {
  const templates = await tx.select().from(journeyTemplates).orderBy(journeyTemplates.name);
  const versions = await tx.select().from(journeyTemplateVersions).orderBy(desc(journeyTemplateVersions.version));
  const usage = await tx.execute<{ template_version_id: string; n: number }>(sql`select template_version_id, count(*)::int as n from patient_journeys group by 1`);
  const usageMap = new Map(usage.rows.map((u) => [u.template_version_id, u.n]));
  return templates.map((t) => ({
    ...t,
    versions: versions.filter((v) => v.templateId === t.id).map((v) => ({ ...v, journeys: usageMap.get(v.id) ?? 0 })),
  }));
}

export async function saveTemplateVersion(tx: Tx, actor: Actor, input: { templateId: string; definition: TemplateDefinition; changeNote: string; publish: boolean }, now = new Date()) {
  await requirePermission(tx, actor, "settings.manage");
  if (input.changeNote.trim().length < 5) throw invalid("Describe what changed in this version.");
  const known = new Set((await tx.select({ c: taskTypes.code }).from(taskTypes)).map((r) => r.c));
  const errors = validateTemplateDefinition(input.definition, known);
  if (errors.length) throw invalid(errors.join(" "));
  const [t] = await tx.select().from(journeyTemplates).where(eq(journeyTemplates.id, input.templateId));
  if (!t) throw notFound();
  const [latest] = await tx.select().from(journeyTemplateVersions).where(eq(journeyTemplateVersions.templateId, t.id)).orderBy(desc(journeyTemplateVersions.version)).limit(1);
  const version = (latest?.version ?? 0) + 1;
  const [v] = await tx
    .insert(journeyTemplateVersions)
    .values({ templateId: t.id, version, definition: input.definition, status: input.publish ? "published" : "draft", changeNote: input.changeNote.trim(), createdBy: actor.id, createdAt: now, publishedAt: input.publish ? now : null })
    .returning();
  await tx.update(journeyTemplates).set({ cycleDays: input.definition.cycleDays }).where(eq(journeyTemplates.id, t.id));
  await audit(tx, actor, { action: "template.version", entityType: "journey_template", entityId: t.id, summary: `Created ${input.publish ? "and published " : ""}v${version} of "${t.name}": ${input.changeNote}`, before: latest ? { version: latest.version } : null, after: { version } });
  return v;
}

export async function publishTemplateVersion(tx: Tx, actor: Actor, versionId: string, now = new Date()) {
  await requirePermission(tx, actor, "settings.manage");
  const [v] = await tx.select().from(journeyTemplateVersions).where(eq(journeyTemplateVersions.id, versionId));
  if (!v) throw notFound();
  await tx.update(journeyTemplateVersions).set({ status: "published", publishedAt: now }).where(eq(journeyTemplateVersions.id, versionId));
  await audit(tx, actor, { action: "template.publish", entityType: "journey_template", entityId: v.templateId, summary: `Published template version v${v.version}` });
}

export async function createTemplate(tx: Tx, actor: Actor, input: { code: string; name: string; description?: string; basedOnVersionId?: string }, now = new Date()) {
  await requirePermission(tx, actor, "settings.manage");
  if (!/^[a-z0-9_]{3,40}$/.test(input.code)) throw invalid("Code must be 3–40 lowercase letters, digits or underscores.");
  let def: TemplateDefinition | null = null;
  if (input.basedOnVersionId) {
    const [v] = await tx.select().from(journeyTemplateVersions).where(eq(journeyTemplateVersions.id, input.basedOnVersionId));
    def = v?.definition ?? null;
  }
  if (!def) throw invalid("Choose a template version to copy from.");
  const [t] = await tx.insert(journeyTemplates).values({ code: input.code, name: input.name, description: input.description ?? null, cycleDays: def.cycleDays, createdAt: now }).returning();
  await tx.insert(journeyTemplateVersions).values({ templateId: t.id, version: 1, definition: def, status: "draft", changeNote: "Created from copy", createdBy: actor.id, createdAt: now });
  await audit(tx, actor, { action: "template.create", entityType: "journey_template", entityId: t.id, summary: `Created template "${input.name}"` });
  return t;
}

// ── Reward rules ──
export const ruleVersionSchema = z.object({
  ruleId: z.string().uuid(),
  points: z.coerce.number().int().min(0).max(1000),
  taskTypes: z.array(z.string()).default([]),
  requireOnTime: z.boolean().default(false),
  requireReview: z.boolean().default(false),
  dailyCap: z.coerce.number().int().min(0).max(1000).optional().nullable(),
  minCompleteness: z.coerce.number().int().min(0).max(100).optional().nullable(),
  effectiveFrom: z.coerce.date().optional(),
  changeNote: z.string().trim().min(5, "Describe the change"),
  isActive: z.boolean().default(true),
});

export async function saveRuleVersion(tx: Tx, actor: Actor, raw: z.input<typeof ruleVersionSchema>, now = new Date()) {
  await requirePermission(tx, actor, "settings.manage");
  const input = ruleVersionSchema.parse(raw);
  const [rule] = await tx.select().from(rewardRules).where(eq(rewardRules.id, input.ruleId));
  if (!rule) throw notFound();
  const [latest] = await tx.select().from(rewardRuleVersions).where(eq(rewardRuleVersions.ruleId, rule.id)).orderBy(desc(rewardRuleVersions.version)).limit(1);
  const effectiveFrom = input.effectiveFrom && input.effectiveFrom > now ? input.effectiveFrom : now;
  const conditions = {
    ...(input.taskTypes.length ? { taskTypes: input.taskTypes } : {}),
    ...(input.requireOnTime ? { requireOnTime: true } : {}),
    ...(input.requireReview ? { requireReview: true } : {}),
    ...(input.dailyCap ? { dailyCap: input.dailyCap } : {}),
    ...(input.minCompleteness ? { minCompleteness: input.minCompleteness } : {}),
  };
  const [v] = await tx
    .insert(rewardRuleVersions)
    .values({ ruleId: rule.id, version: (latest?.version ?? 0) + 1, points: input.points, conditions, effectiveFrom, changeNote: input.changeNote, createdBy: actor.id, createdAt: now })
    .returning();
  if (rule.isActive !== input.isActive) await tx.update(rewardRules).set({ isActive: input.isActive }).where(eq(rewardRules.id, rule.id));
  await audit(tx, actor, { action: "reward_rule.version", entityType: "reward_rule", entityId: rule.id, summary: `"${rule.name}" v${v.version}: ${input.points} pts — ${input.changeNote}`, before: latest ? { points: latest.points, conditions: latest.conditions } : null, after: { points: input.points, conditions, active: input.isActive } });
  return v;
}

// ── Task types ──
export const taskTypeSchema = z.object({
  code: z.string().regex(/^[a-z0-9_]{3,40}$/, "Lowercase letters, digits and underscores"),
  name: z.string().trim().min(3).max(80),
  description: z.string().trim().max(500).optional(),
  category: z.enum(["clinical", "communication", "admin", "review"]),
  defaultRole: z.enum(["nutritionist", "operations", "team_leader"]),
  defaultDurationMinutes: z.coerce.number().int().min(5).max(240),
  difficultyWeight: z.coerce.number().min(0.5).max(5),
  minSummaryChars: z.coerce.number().int().min(10).max(1000),
  requiresContact: z.boolean().default(true),
  isActive: z.boolean().default(true),
});

export async function saveTaskType(tx: Tx, actor: Actor, raw: z.input<typeof taskTypeSchema>, now = new Date()) {
  await requirePermission(tx, actor, "settings.manage");
  const input = taskTypeSchema.parse(raw);
  const [existing] = await tx.select().from(taskTypes).where(eq(taskTypes.code, input.code));
  if (existing) await tx.update(taskTypes).set({ ...input, description: input.description ?? null, updatedAt: now }).where(eq(taskTypes.code, input.code));
  else await tx.insert(taskTypes).values({ ...input, description: input.description ?? null, createdAt: now, updatedAt: now });
  await audit(tx, actor, { action: existing ? "task_type.update" : "task_type.create", entityType: "task_type", entityId: input.code, summary: `${existing ? "Updated" : "Created"} task type ${input.name}`, before: existing ?? null, after: input });
}

// ── Escalation rules ──
export async function saveEscalationRule(tx: Tx, actor: Actor, input: { code: string; thresholdValue: number; thresholdUnit: string; notifyRole: string; severity: "low" | "medium" | "high" | "critical"; isActive: boolean }, now = new Date()) {
  await requirePermission(tx, actor, "settings.manage");
  const [r] = await tx.select().from(escalationRules).where(eq(escalationRules.code, input.code));
  if (!r) throw notFound();
  if (!["working_hours", "hours", "minutes", "attempts"].includes(input.thresholdUnit)) throw invalid("Invalid threshold unit.");
  if (!["operations_lead", "team_leader", "clinician", "super_admin"].includes(input.notifyRole)) throw invalid("Invalid notify role.");
  if (!Number.isInteger(input.thresholdValue) || input.thresholdValue < 0 || input.thresholdValue > 1000) throw invalid("Threshold must be a whole number 0–1000.");
  await tx.update(escalationRules).set({ thresholdValue: input.thresholdValue, thresholdUnit: input.thresholdUnit, notifyRole: input.notifyRole, severity: input.severity, isActive: input.isActive, updatedBy: actor.id, updatedAt: now }).where(eq(escalationRules.code, input.code));
  await audit(tx, actor, { action: "escalation_rule.update", entityType: "escalation_rule", entityId: input.code, summary: `Updated escalation rule "${r.name}"`, before: r, after: input });
}

// ── Clinical thresholds (clinician-approved) ──
export const thresholdSchema = z.object({
  metricType: z.enum(["hba1c", "fasting_glucose", "post_meal_glucose", "random_glucose", "weight", "height", "waist", "blood_pressure"]),
  comparator: z.enum(["gt", "gte", "lt", "lte"]),
  value: z.coerce.number(),
  unit: z.string().min(1),
  severity: z.enum(["low", "medium", "high", "critical"]),
  message: z.string().trim().min(10).max(300),
  approvedByName: z.string().trim().max(120).optional(),
});

export async function saveThreshold(tx: Tx, actor: Actor, raw: z.input<typeof thresholdSchema>, now = new Date()) {
  await requirePermission(tx, actor, "settings.manage");
  const input = thresholdSchema.parse(raw);
  const approved = Boolean(input.approvedByName && input.approvedByName.length >= 3);
  const [t] = await tx.insert(clinicalAlertThresholds).values({ ...input, approvedByName: input.approvedByName ?? null, status: approved ? "approved" : "draft", approvedAt: approved ? now : null, createdBy: actor.id, createdAt: now }).returning();
  await audit(tx, actor, { action: "threshold.create", entityType: "clinical_threshold", entityId: t.id, summary: `Created ${approved ? "approved" : "draft"} threshold for ${input.metricType}${approved ? ` (approved by ${input.approvedByName})` : ""}` });
  return t;
}

export async function setThresholdStatus(tx: Tx, actor: Actor, id: string, status: "approved" | "retired", approvedByName?: string, now = new Date()) {
  await requirePermission(tx, actor, "settings.manage");
  if (status === "approved" && (!approvedByName || approvedByName.trim().length < 3)) throw invalid("Record the name of the approving clinician.");
  await tx.update(clinicalAlertThresholds).set({ status, ...(status === "approved" ? { approvedByName: approvedByName!.trim(), approvedAt: now } : {}) }).where(eq(clinicalAlertThresholds.id, id));
  await audit(tx, actor, { action: `threshold.${status}`, entityType: "clinical_threshold", entityId: id, summary: `Threshold ${status}${approvedByName ? ` by ${approvedByName}` : ""}` });
}

// ── Role permissions ──
export async function setRolePermission(tx: Tx, actor: Actor, role: Role, permission: string, granted: boolean) {
  await requirePermission(tx, actor, "settings.manage");
  if (!(permission in PERMISSIONS)) throw invalid("Unknown permission.");
  if (role === "super_admin" && !granted && LOCKED_SUPER_ADMIN.includes(permission as Permission)) throw invalid("This Super Admin permission cannot be removed.");
  if (granted) await tx.insert(rolePermissions).values({ role, permission, grantedBy: actor.id }).onConflictDoNothing();
  else await tx.delete(rolePermissions).where(and(eq(rolePermissions.role, role), eq(rolePermissions.permission, permission)));
  invalidatePermissionCache();
  await audit(tx, actor, { action: granted ? "permission.grant" : "permission.revoke", entityType: "role", entityId: role, summary: `${granted ? "Granted" : "Revoked"} ${permission} for ${role}` });
}

// ── Membership plans ──
export const planSchema = z.object({
  id: z.string().uuid().optional(),
  code: z.string().regex(/^[A-Z0-9-]{3,20}$/, "Uppercase letters, digits and dashes"),
  name: z.string().trim().min(3).max(120),
  durationMonths: z.coerce.number().int().min(1).max(36),
  journeyTemplateId: z.string().uuid(),
  continuationTemplateId: z.string().uuid().optional().nullable(),
  priceRupees: z.coerce.number().min(0).optional().nullable(),
  externalProductNames: z.array(z.string().trim().min(2)).default([]),
  isActive: z.boolean().default(true),
});

export async function savePlan(tx: Tx, actor: Actor, raw: z.input<typeof planSchema>, now = new Date()) {
  await requirePermission(tx, actor, "settings.manage");
  const input = planSchema.parse(raw);
  const values = { code: input.code, name: input.name, durationMonths: input.durationMonths, journeyTemplateId: input.journeyTemplateId, continuationTemplateId: input.continuationTemplateId ?? null, pricePaise: input.priceRupees ? Math.round(input.priceRupees * 100) : null, externalProductNames: input.externalProductNames, isActive: input.isActive };
  if (input.id) await tx.update(membershipPlans).set(values).where(eq(membershipPlans.id, input.id));
  else await tx.insert(membershipPlans).values({ ...values, createdAt: now });
  await audit(tx, actor, { action: input.id ? "plan.update" : "plan.create", entityType: "membership_plan", entityId: input.id ?? input.code, summary: `${input.id ? "Updated" : "Created"} plan ${input.name}` });
}

// ── Generic settings sections ──
export async function saveSettings<K extends keyof Settings>(tx: Tx, actor: Actor, key: K, value: Settings[K]) {
  await requirePermission(tx, actor, "settings.manage");
  const current = await getSettings(tx);
  await updateSettingsSection(tx, actor, key, { ...current[key], ...value });
}
