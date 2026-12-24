/** Seeds the editable default configuration. Idempotent. */
import { eq } from "drizzle-orm";
import type { Tx } from "../db";
import { clinicalAlertThresholds, escalationRules, journeyTemplates, journeyTemplateVersions, membershipPlans, rewardRules, rewardRuleVersions, taskTypes } from "../db/schema";
import { DEFAULT_90_DAY_TEMPLATE, DEFAULT_CONTINUATION_TEMPLATE, DEFAULT_ESCALATION_RULES, DEFAULT_PLANS, DEFAULT_REWARD_RULES, DEFAULT_TASK_TYPES, DEMO_THRESHOLDS } from "../defaults";
import { seedRolePermissions } from "../auth/permissions";

export async function seedBaseConfig(tx: Tx, opts: { demoThresholds?: boolean } = {}) {
  await seedRolePermissions(tx);
  for (const t of DEFAULT_TASK_TYPES) await tx.insert(taskTypes).values(t).onConflictDoNothing();

  async function template(code: string, name: string, description: string, def: typeof DEFAULT_90_DAY_TEMPLATE) {
    let [t] = await tx.select().from(journeyTemplates).where(eq(journeyTemplates.code, code));
    if (!t) {
      [t] = await tx.insert(journeyTemplates).values({ code, name, description, cycleDays: def.cycleDays }).returning();
      await tx.insert(journeyTemplateVersions).values({ templateId: t.id, version: 1, definition: def, status: "published", changeNote: "Initial default roadmap", publishedAt: new Date() });
    }
    return t;
  }
  const main = await template("quantum_90_day", "Quantum 90-Day Patient Success Roadmap", "Default 4-phase roadmap: onboarding, lifestyle implementation, continued monitoring, evaluation & continuation.", DEFAULT_90_DAY_TEMPLATE);
  const cont = await template("quantum_continuation", "Quantum Continuation Care (90 days)", "Lower-intensity cycle used after the first 90 days for 6- and 12-month memberships.", DEFAULT_CONTINUATION_TEMPLATE);

  for (const p of DEFAULT_PLANS) {
    await tx.insert(membershipPlans).values({ ...p, journeyTemplateId: main.id, continuationTemplateId: cont.id }).onConflictDoNothing();
  }
  for (const r of DEFAULT_REWARD_RULES) {
    let [rule] = await tx.select().from(rewardRules).where(eq(rewardRules.code, r.code));
    if (!rule) {
      [rule] = await tx.insert(rewardRules).values({ code: r.code, name: r.name, description: r.description, trigger: r.trigger }).returning();
      await tx.insert(rewardRuleVersions).values({ ruleId: rule.id, version: 1, points: r.points, conditions: r.conditions, effectiveFrom: new Date("2020-01-01T00:00:00Z"), changeNote: "Initial rule" });
    }
  }
  for (const e of DEFAULT_ESCALATION_RULES) await tx.insert(escalationRules).values(e).onConflictDoNothing();
  if (opts.demoThresholds) {
    const existing = await tx.select().from(clinicalAlertThresholds);
    if (!existing.length) {
      for (const t of DEMO_THRESHOLDS) {
        await tx.insert(clinicalAlertThresholds).values({ ...t, status: "approved", approvedByName: "DEMO ONLY – Fictional clinician (replace before real use)", approvedAt: new Date() });
      }
    }
  }
  return { mainTemplateId: main.id, continuationTemplateId: cont.id };
}
