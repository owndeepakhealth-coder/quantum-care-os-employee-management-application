/**
 * Reward engine & tamper-resistant points ledger.
 *
 * Every point movement is a row in point_transactions (append-only, enforced by a DB
 * trigger). Rows are hash-chained per employee (hash = SHA-256 of the canonical row +
 * previous hash), sequence-numbered, and written while holding a row lock on the
 * employee's wallet, inside the caller's transaction. Each posting carries a unique
 * idempotency key, so the same award, reservation or payout can never be applied twice.
 * The wallet holds cached balances guarded by non-negative CHECK constraints.
 */
import { and, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { asSystem, type Actor, type Tx } from "../db";
import {
  employeeWallets,
  pointAppeals,
  pointTransactions,
  qualityReviews,
  rewardRules,
  rewardRuleVersions,
  tasks,
  users,
} from "../db/schema";
import { sha256Hex } from "../crypto";
import type { Settings } from "../settings";
import { getSettings } from "../settings";
import { endOfDay, startOfDay } from "@/lib/time";
import { requirePermission } from "../auth/permissions";
import { forbidden, invalid, notFound } from "../errors";
import { notify } from "./notifications";
import { audit } from "../audit";

export type LedgerType = (typeof pointTransactions.$inferInsert)["entryType"];

const DELTAS: Record<LedgerType, (p: number) => { pending: number; available: number; reserved: number; redeemed: number; lifetime: number }> = {
  award_pending: (p) => ({ pending: p, available: 0, reserved: 0, redeemed: 0, lifetime: 0 }),
  award_confirmed: (p) => ({ pending: 0, available: p, reserved: 0, redeemed: 0, lifetime: p }),
  confirm_pending: (p) => ({ pending: -p, available: p, reserved: 0, redeemed: 0, lifetime: p }),
  reject_pending: (p) => ({ pending: -p, available: 0, reserved: 0, redeemed: 0, lifetime: 0 }),
  reserve: (p) => ({ pending: 0, available: -p, reserved: p, redeemed: 0, lifetime: 0 }),
  release: (p) => ({ pending: 0, available: p, reserved: -p, redeemed: 0, lifetime: 0 }),
  redeem: (p) => ({ pending: 0, available: 0, reserved: -p, redeemed: p, lifetime: 0 }),
  adjustment: (p) => ({ pending: 0, available: p, reserved: 0, redeemed: 0, lifetime: p }),
  appeal_award: (p) => ({ pending: 0, available: p, reserved: 0, redeemed: 0, lifetime: p }),
};

export function canonicalLedgerString(r: {
  employeeId: string; seq: number; entryType: string; points: number; pendingDelta: number; availableDelta: number; reservedDelta: number; redeemedDelta: number;
  taskId: string | null; ruleVersionId: string | null; redemptionId: string | null; idempotencyKey: string; createdAt: Date; prevHash: string;
}) {
  return JSON.stringify([
    r.employeeId, r.seq, r.entryType, r.points, r.pendingDelta, r.availableDelta, r.reservedDelta, r.redeemedDelta,
    r.taskId ?? null, r.ruleVersionId ?? null, r.redemptionId ?? null, r.idempotencyKey, r.createdAt.toISOString(), r.prevHash,
  ]);
}

export type PostInput = {
  employeeId: string;
  entryType: LedgerType;
  points: number; // positive magnitude (adjustments may be negative)
  reason: string;
  idempotencyKey: string;
  taskId?: string | null;
  ruleVersionId?: string | null;
  ruleCode?: string | null;
  redemptionId?: string | null;
  relatedTransactionId?: string | null;
  metadata?: Record<string, unknown>;
  createdBy?: string | null;
};

/** Posts one ledger entry. Returns { duplicate: true } if the idempotency key was already used. */
export async function postLedger(tx: Tx, input: PostInput, now = new Date()) {
  if (!Number.isInteger(input.points) || (input.entryType !== "adjustment" && input.points <= 0) || input.points === 0) throw invalid("Ledger entries must move a non-zero whole number of points.");
  return asSystem(tx, async () => {
    await tx.insert(employeeWallets).values({ employeeId: input.employeeId }).onConflictDoNothing();
    const [wallet] = await tx.select().from(employeeWallets).where(eq(employeeWallets.employeeId, input.employeeId)).for("update");
    const [existing] = await tx.select().from(pointTransactions).where(eq(pointTransactions.idempotencyKey, input.idempotencyKey));
    if (existing) return { duplicate: true as const, entry: existing };
    const d = DELTAS[input.entryType](input.points);
    const createdAt = new Date(Math.floor(now.getTime()));
    const row = {
      employeeId: input.employeeId,
      seq: wallet.lastSeq + 1,
      entryType: input.entryType,
      points: input.points,
      pendingDelta: d.pending,
      availableDelta: d.available,
      reservedDelta: d.reserved,
      redeemedDelta: d.redeemed,
      taskId: input.taskId ?? null,
      ruleVersionId: input.ruleVersionId ?? null,
      redemptionId: input.redemptionId ?? null,
      idempotencyKey: input.idempotencyKey,
      createdAt,
      prevHash: wallet.lastHash,
    };
    const hash = sha256Hex(canonicalLedgerString(row));
    const [entry] = await tx
      .insert(pointTransactions)
      .values({ ...row, ruleCode: input.ruleCode ?? null, relatedTransactionId: input.relatedTransactionId ?? null, reason: input.reason, metadata: input.metadata ?? null, createdBy: input.createdBy ?? null, hash })
      .returning();
    // CHECK constraints reject any posting that would make a balance negative (e.g. double redemption).
    await tx
      .update(employeeWallets)
      .set({
        pendingPoints: sql`${employeeWallets.pendingPoints} + ${d.pending}`,
        availablePoints: sql`${employeeWallets.availablePoints} + ${d.available}`,
        reservedPoints: sql`${employeeWallets.reservedPoints} + ${d.reserved}`,
        redeemedPoints: sql`${employeeWallets.redeemedPoints} + ${d.redeemed}`,
        lifetimePoints: sql`${employeeWallets.lifetimePoints} + ${d.lifetime}`,
        lastSeq: row.seq,
        lastHash: hash,
        updatedAt: now,
      })
      .where(eq(employeeWallets.employeeId, input.employeeId));
    return { duplicate: false as const, entry };
  });
}

export async function currentRuleVersions(tx: Tx, triggers: string[], now = new Date()) {
  const rows = await tx.execute<{ rule_id: string; code: string; name: string; trigger: string; version_id: string; version: number; points: number; conditions: Record<string, unknown> }>(sql`
    select distinct on (r.id) r.id as rule_id, r.code, r.name, r.trigger, v.id as version_id, v.version, v.points, v.conditions
    from reward_rules r join reward_rule_versions v on v.rule_id = r.id
    where r.is_active and r.trigger in (${sql.join(triggers.map((t) => sql`${t}`), sql`, `)}) and v.effective_from <= ${now}
    order by r.id, v.version desc`);
  return rows.rows.map((r) => ({ ruleId: r.rule_id, code: r.code, name: r.name, trigger: r.trigger, versionId: r.version_id, version: r.version, points: r.points, conditions: r.conditions as { taskTypes?: string[]; requireOnTime?: boolean; requireReview?: boolean; dailyCap?: number; minCompleteness?: number } }));
}

export type AwardResult = { ruleCode: string; status: "confirmed" | "pending" | "skipped" | "duplicate"; points: number; reason: string };

async function awardedToday(tx: Tx, employeeId: string, now: Date, ruleCode?: string) {
  const [r] = await asSystem(tx, () =>
    tx
      .select({ s: sql<number>`coalesce(sum(${pointTransactions.points}), 0)::int` })
      .from(pointTransactions)
      .where(and(
        eq(pointTransactions.employeeId, employeeId),
        inArray(pointTransactions.entryType, ["award_pending", "award_confirmed"]),
        gte(pointTransactions.createdAt, startOfDay(now)),
        lt(pointTransactions.createdAt, endOfDay(now)),
        ruleCode ? eq(pointTransactions.ruleCode, ruleCode) : undefined,
      )),
  );
  return r?.s ?? 0;
}

/** Applies per-rule and global daily caps, then posts a pending or confirmed award. */
async function award(tx: Tx, input: { employeeId: string; rule: Awaited<ReturnType<typeof currentRuleVersions>>[number]; pending: boolean; key: string; taskId?: string | null; reason: string; settings: Settings; metadata?: Record<string, unknown>; createdBy?: string | null }, now: Date): Promise<AwardResult> {
  const { rule, settings } = input;
  let points = rule.points;
  if (rule.conditions.dailyCap) points = Math.min(points, rule.conditions.dailyCap - (await awardedToday(tx, input.employeeId, now, rule.code)));
  points = Math.min(points, settings.rewards.globalDailyCap - (await awardedToday(tx, input.employeeId, now)));
  if (points <= 0) return { ruleCode: rule.code, status: "skipped", points: 0, reason: "Daily points cap reached — activity recorded, no further points today" };
  const res = await postLedger(tx, {
    employeeId: input.employeeId,
    entryType: input.pending ? "award_pending" : "award_confirmed",
    points,
    reason: input.reason,
    idempotencyKey: input.key,
    taskId: input.taskId ?? null,
    ruleVersionId: rule.versionId,
    ruleCode: rule.code,
    metadata: { ruleVersion: rule.version, cappedFrom: points < rule.points ? rule.points : undefined, ...input.metadata },
    createdBy: input.createdBy ?? null,
  }, now);
  if (res.duplicate) return { ruleCode: rule.code, status: "duplicate", points: 0, reason: "Already awarded for this activity" };
  return { ruleCode: rule.code, status: input.pending ? "pending" : "confirmed", points, reason: input.pending ? "Pending verification" : "Awarded" };
}

/**
 * Point-awarding pipeline for a completed task:
 *  1 ownership → 2 completion details → 3 qualifying rule → 4 on-time → 5 duplicates
 *  → 6 quality / fraud rules → 7 provisional or confirmed → 8 ledger → 9 wallet.
 */
export async function evaluateTaskRewards(
  tx: Tx,
  ctx: { task: typeof tasks.$inferSelect; outcome: string; completenessScore: number; flags: string[]; settings: Settings; now: Date },
): Promise<AwardResult[]> {
  const { task, settings, now } = ctx;
  if (!settings.rewards.enabled) return [{ ruleCode: "*", status: "skipped", points: 0, reason: "Reward programme disabled" }];
  if (!task.assigneeId || task.completedBy !== task.assigneeId) return [{ ruleCode: "*", status: "skipped", points: 0, reason: "Completed on behalf of the assignee — no points" }];
  if (!task.pointsEligible || task.source === "adhoc") return [{ ruleCode: "*", status: "skipped", points: 0, reason: "Ad-hoc / additional activity is not point-eligible" }];
  if (ctx.outcome !== "completed") return [{ ruleCode: "*", status: "skipped", points: 0, reason: "No points for unsuccessful contact — and no penalty" }];
  const [u] = await tx.select({ role: users.role }).from(users).where(eq(users.id, task.assigneeId));
  if (u?.role === "super_admin") return [];
  const rules = await currentRuleVersions(tx, ["task_completed", "documentation_complete"], now);
  const results: AwardResult[] = [];
  for (const rule of rules) {
    if (!rule.conditions.taskTypes?.includes(task.taskType)) continue;
    if (rule.trigger === "documentation_complete" && ctx.completenessScore < (rule.conditions.minCompleteness ?? 80)) {
      results.push({ ruleCode: rule.code, status: "skipped", points: 0, reason: `Documentation ${ctx.completenessScore}% complete (needs ${rule.conditions.minCompleteness ?? 80}%)` });
      continue;
    }
    if (rule.conditions.requireOnTime && !task.onTime) {
      results.push({ ruleCode: rule.code, status: "skipped", points: 0, reason: "Completed after the due time" });
      continue;
    }
    const pending = Boolean(rule.conditions.requireReview) || ctx.flags.length > 0;
    // Keyed by milestone so retries of the same journey activity can never earn twice.
    const key = task.milestoneId ? `ms:${task.milestoneId}:${rule.code}` : `task:${task.id}:${rule.code}`;
    results.push(await award(tx, { employeeId: task.assigneeId, rule, pending, key, taskId: task.id, reason: `${rule.name} — ${task.title}`, settings, metadata: ctx.flags.length ? { flags: ctx.flags } : undefined }, now));
  }
  const total = results.filter((r) => r.status === "confirmed" || r.status === "pending").reduce((s, r) => s + r.points, 0);
  if (total > 0) {
    await notify(tx, {
      userId: task.assigneeId,
      category: "reward",
      title: `+${total} points ${results.some((r) => r.status === "pending") ? "(pending verification)" : "earned"}`,
      body: results.filter((r) => r.points > 0).map((r) => `${r.ruleCode.replace(/_/g, " ")}: +${r.points}${r.status === "pending" ? " (pending)" : ""}`).join(" · "),
      previewText: `You earned ${total} reward points.`,
      link: "/wallet",
      taskId: task.id,
      dedupeKey: `reward:${task.id}`,
    }, now);
  }
  return results;
}

export async function awardOnboarding(tx: Tx, ctx: { patientId: string; employeeId: string; patientCode: string; settings: Settings; now: Date }) {
  const [rule] = await currentRuleVersions(tx, ["onboarding_within_sla"], ctx.now);
  if (!rule || !ctx.settings.rewards.enabled) return null;
  const [u] = await tx.select({ role: users.role }).from(users).where(eq(users.id, ctx.employeeId));
  if (u?.role === "super_admin") return null;
  return award(tx, { employeeId: ctx.employeeId, rule, pending: Boolean(rule.conditions.requireReview), key: `onboarding:${ctx.patientId}`, reason: `${rule.name} — ${ctx.patientCode}`, settings: ctx.settings }, ctx.now);
}

async function pendingAwardsForTask(tx: Tx, taskId: string) {
  return asSystem(tx, async () => {
    const awards = await tx.select().from(pointTransactions).where(and(eq(pointTransactions.taskId, taskId), eq(pointTransactions.entryType, "award_pending")));
    const settled = await tx.select({ rel: pointTransactions.relatedTransactionId }).from(pointTransactions).where(and(eq(pointTransactions.taskId, taskId), inArray(pointTransactions.entryType, ["confirm_pending", "reject_pending"])));
    const done = new Set(settled.map((s) => s.rel));
    return awards.filter((a) => !done.has(a.id));
  });
}

export async function confirmPendingForTask(tx: Tx, actor: Actor, taskId: string, now = new Date()) {
  for (const a of await pendingAwardsForTask(tx, taskId)) {
    await postLedger(tx, { employeeId: a.employeeId, entryType: "confirm_pending", points: a.points, reason: `Verified by ${actor.name}: ${a.reason}`, idempotencyKey: `confirm:${a.id}`, taskId, ruleVersionId: a.ruleVersionId, ruleCode: a.ruleCode, relatedTransactionId: a.id, createdBy: actor.id }, now);
  }
}

export async function rejectPendingForTask(tx: Tx, actor: Actor, taskId: string, note: string, now = new Date()) {
  for (const a of await pendingAwardsForTask(tx, taskId)) {
    await postLedger(tx, { employeeId: a.employeeId, entryType: "reject_pending", points: a.points, reason: `Not verified by ${actor.name}: ${note}`, idempotencyKey: `reject:${a.id}`, taskId, ruleVersionId: a.ruleVersionId, ruleCode: a.ruleCode, relatedTransactionId: a.id, createdBy: actor.id }, now);
  }
}

// ───────────────────────────── Recognition, appeals, adjustments ─────────────────────────────
export async function nominateRecognition(tx: Tx, actor: Actor, input: { employeeId: string; taskId?: string | null; note: string }, now = new Date()) {
  await requirePermission(tx, actor, "rewards.nominate");
  if (input.employeeId === actor.id) throw forbidden("You cannot nominate yourself.");
  if (input.note.trim().length < 15) throw invalid("Describe the quality of care being recognised (15+ characters).");
  const autoApprove = actor.role === "super_admin";
  const [review] = await tx
    .insert(qualityReviews)
    .values({ taskId: input.taskId ?? null, employeeId: input.employeeId, reviewerId: actor.id, reviewType: "quality_recognition", decision: autoApprove ? "approved" : "nominated", note: input.note, approvedBy: autoApprove ? actor.id : null, approvedAt: autoApprove ? now : null, createdAt: now })
    .returning();
  if (autoApprove) await grantRecognition(tx, actor, review.id, now);
  else {
    const admins = await tx.select({ id: users.id }).from(users).where(and(eq(users.role, "super_admin"), eq(users.isActive, true)));
    for (const a of admins) await notify(tx, { userId: a.id, category: "reward", title: "Quality recognition awaiting approval", body: input.note, previewText: "A quality recognition nomination needs approval.", link: "/team?tab=reviews", dedupeKey: `nomination:${review.id}:${a.id}` }, now);
  }
  await audit(tx, actor, { action: "recognition.nominate", entityType: "quality_review", entityId: review.id, summary: `Nominated recognition for employee`, after: { employeeId: input.employeeId } });
  return review;
}

async function grantRecognition(tx: Tx, actor: Actor, reviewId: string, now: Date) {
  const [review] = await tx.select().from(qualityReviews).where(eq(qualityReviews.id, reviewId));
  const [rule] = await currentRuleVersions(tx, ["quality_recognition"], now);
  if (!rule) throw invalid("The quality recognition rule is inactive.");
  const settings = await getSettings(tx);
  const res = await postLedger(tx, { employeeId: review.employeeId, entryType: "award_confirmed", points: rule.points, reason: `${rule.name}: ${review.note ?? ""}`.slice(0, 300), idempotencyKey: `recognition:${reviewId}`, taskId: review.taskId, ruleVersionId: rule.versionId, ruleCode: rule.code, createdBy: actor.id }, now);
  void settings;
  if (!res.duplicate) {
    await notify(tx, { userId: review.employeeId, category: "reward", title: `Quality recognition approved: +${rule.points} points`, body: review.note ?? "", previewText: "You received an approved quality recognition.", link: "/wallet", dedupeKey: `recognition:${reviewId}` }, now);
  }
}

export async function decideRecognition(tx: Tx, actor: Actor, reviewId: string, decision: "approved" | "rejected", note: string, now = new Date()) {
  await requirePermission(tx, actor, "rewards.approve_recognition");
  const [review] = await tx.select().from(qualityReviews).where(eq(qualityReviews.id, reviewId)).for("update");
  if (!review || review.reviewType !== "quality_recognition") throw notFound();
  if (review.decision !== "nominated") throw invalid("This nomination has already been decided.");
  if (review.employeeId === actor.id) throw forbidden("You cannot approve your own recognition.");
  await tx.update(qualityReviews).set({ decision, approvedBy: actor.id, approvedAt: now, note: note ? `${review.note}\n— ${actor.name}: ${note}` : review.note }).where(eq(qualityReviews.id, reviewId));
  if (decision === "approved") await grantRecognition(tx, actor, reviewId, now);
  await audit(tx, actor, { action: `recognition.${decision}`, entityType: "quality_review", entityId: reviewId, summary: `Recognition ${decision}` });
}

export async function fileAppeal(tx: Tx, actor: Actor, input: { taskId: string; reason: string }, now = new Date()) {
  if (input.reason.trim().length < 20) throw invalid("Explain the appeal with supporting evidence (20+ characters).");
  const [t] = await tx.select().from(tasks).where(eq(tasks.id, input.taskId));
  if (!t) throw notFound();
  if (t.completedBy !== actor.id && t.assigneeId !== actor.id) throw forbidden("You can only appeal decisions about your own tasks.");
  const [appeal] = await tx.insert(pointAppeals).values({ employeeId: actor.id, taskId: input.taskId, reason: input.reason.trim(), createdAt: now }).onConflictDoNothing().returning();
  if (!appeal) throw invalid("You already have an open appeal for this task.");
  const admins = await tx.select({ id: users.id }).from(users).where(and(eq(users.role, "super_admin"), eq(users.isActive, true)));
  for (const a of admins) await notify(tx, { userId: a.id, category: "reward", title: `Point appeal from ${actor.name}`, body: input.reason, previewText: "A points appeal needs a decision.", link: "/team?tab=appeals", dedupeKey: `appeal:${appeal.id}:${a.id}` }, now);
  await audit(tx, actor, { action: "appeal.file", entityType: "point_appeal", entityId: appeal.id, summary: `Filed appeal for task "${t.title}"` });
  return appeal;
}

export async function decideAppeal(tx: Tx, actor: Actor, appealId: string, input: { decision: "upheld" | "denied"; note: string; points?: number }, now = new Date()) {
  await requirePermission(tx, actor, "appeals.decide");
  if (input.note.trim().length < 10) throw invalid("Explain the decision (10+ characters).");
  const [a] = await tx.select().from(pointAppeals).where(eq(pointAppeals.id, appealId)).for("update");
  if (!a) throw notFound();
  if (a.status !== "open") throw invalid("This appeal has already been decided.");
  if (a.employeeId === actor.id) throw forbidden("You cannot decide your own appeal.");
  await tx.update(pointAppeals).set({ status: input.decision, decidedBy: actor.id, decisionNote: input.note, decidedAt: now }).where(eq(pointAppeals.id, appealId));
  if (input.decision === "upheld") {
    const points = Math.round(input.points ?? 0);
    if (points < 1 || points > 200) throw invalid("Upheld appeals must restore between 1 and 200 points.");
    await postLedger(tx, { employeeId: a.employeeId, entryType: "appeal_award", points, reason: `Appeal upheld: ${input.note}`, idempotencyKey: `appeal:${appealId}`, taskId: a.taskId, createdBy: actor.id }, now);
    await tx.update(tasks).set({ verificationStatus: "approved", verificationNote: `Appeal upheld: ${input.note}` }).where(and(eq(tasks.id, a.taskId), eq(tasks.verificationStatus, "rejected")));
  }
  await notify(tx, { userId: a.employeeId, category: "reward", title: `Appeal ${input.decision}`, body: input.note, previewText: `Your points appeal was ${input.decision}.`, link: "/wallet", dedupeKey: `appeal-decision:${appealId}` }, now);
  await audit(tx, actor, { action: `appeal.${input.decision}`, entityType: "point_appeal", entityId: appealId, summary: `Appeal ${input.decision}`, after: input });
}

export async function manualAdjustment(tx: Tx, actor: Actor, input: { employeeId: string; points: number; reason: string; requestId: string }, now = new Date()) {
  await requirePermission(tx, actor, "rewards.adjust");
  if (input.employeeId === actor.id) throw forbidden("You cannot adjust your own wallet.");
  if (!Number.isInteger(input.points) || input.points === 0 || Math.abs(input.points) > 5000) throw invalid("Adjustment must be a non-zero whole number up to ±5000.");
  if (input.reason.trim().length < 10) throw invalid("Document the reason for the adjustment.");
  const res = await postLedger(tx, { employeeId: input.employeeId, entryType: "adjustment", points: input.points, reason: `Manual adjustment: ${input.reason}`, idempotencyKey: `adjust:${input.requestId}`, createdBy: actor.id }, now);
  await audit(tx, actor, { action: "ledger.adjust", entityType: "wallet", entityId: input.employeeId, summary: `Manual adjustment ${input.points > 0 ? "+" : ""}${input.points} points`, after: input });
  return res;
}

// ───────────────────────────── Wallet & ledger views ─────────────────────────────
export async function getWallet(tx: Tx, employeeId: string) {
  const [w] = await tx.select().from(employeeWallets).where(eq(employeeWallets.employeeId, employeeId));
  return w ?? { employeeId, lifetimePoints: 0, pendingPoints: 0, availablePoints: 0, reservedPoints: 0, redeemedPoints: 0, lastSeq: 0, lastHash: "GENESIS", updatedAt: new Date() };
}

export async function ledgerFor(tx: Tx, employeeId: string, limit = 100) {
  return tx.select().from(pointTransactions).where(eq(pointTransactions.employeeId, employeeId)).orderBy(desc(pointTransactions.seq)).limit(limit);
}

export async function pointsInRange(tx: Tx, employeeId: string, from: Date, to: Date) {
  const [r] = await tx
    .select({
      confirmed: sql<number>`coalesce(sum(${pointTransactions.points}) filter (where ${pointTransactions.entryType} in ('award_confirmed','confirm_pending','appeal_award')), 0)::int`,
      pending: sql<number>`coalesce(sum(${pointTransactions.points}) filter (where ${pointTransactions.entryType} = 'award_pending'), 0)::int`,
    })
    .from(pointTransactions)
    .where(and(eq(pointTransactions.employeeId, employeeId), gte(pointTransactions.createdAt, from), lt(pointTransactions.createdAt, to)));
  return { confirmed: r?.confirmed ?? 0, pending: r?.pending ?? 0, earned: (r?.confirmed ?? 0) + (r?.pending ?? 0) };
}

/** Recomputes every hash chain and balance; any tampering or drift is reported. */
export async function verifyLedger(tx: Tx, employeeId?: string) {
  return asSystem(tx, async () => {
    const wallets = await tx.select().from(employeeWallets).where(employeeId ? eq(employeeWallets.employeeId, employeeId) : undefined);
    const problems: string[] = [];
    let entries = 0;
    for (const w of wallets) {
      const rows = await tx.select().from(pointTransactions).where(eq(pointTransactions.employeeId, w.employeeId)).orderBy(pointTransactions.seq);
      let prev = "GENESIS";
      const sums = { pending: 0, available: 0, reserved: 0, redeemed: 0 };
      rows.forEach((r, i) => {
        entries++;
        if (r.seq !== i + 1) problems.push(`${w.employeeId}: sequence gap at ${r.seq}`);
        if (r.prevHash !== prev) problems.push(`${w.employeeId}: broken chain at seq ${r.seq}`);
        const expected = sha256Hex(canonicalLedgerString({ ...r, taskId: r.taskId, ruleVersionId: r.ruleVersionId, redemptionId: r.redemptionId }));
        if (expected !== r.hash) problems.push(`${w.employeeId}: hash mismatch at seq ${r.seq}`);
        prev = r.hash;
        sums.pending += r.pendingDelta;
        sums.available += r.availableDelta;
        sums.reserved += r.reservedDelta;
        sums.redeemed += r.redeemedDelta;
      });
      if (rows.length && w.lastHash !== prev) problems.push(`${w.employeeId}: wallet head hash differs from chain`);
      if (sums.pending !== w.pendingPoints || sums.available !== w.availablePoints || sums.reserved !== w.reservedPoints || sums.redeemed !== w.redeemedPoints) {
        problems.push(`${w.employeeId}: wallet balances differ from ledger totals`);
      }
    }
    return { ok: problems.length === 0, wallets: wallets.length, entries, problems };
  });
}

export async function listRulesWithVersions(tx: Tx) {
  const rules = await tx.select().from(rewardRules).orderBy(rewardRules.name);
  const versions = await tx.select({ v: rewardRuleVersions, by: users.fullName }).from(rewardRuleVersions).leftJoin(users, eq(users.id, rewardRuleVersions.createdBy)).orderBy(desc(rewardRuleVersions.version));
  return rules.map((r) => {
    const vs = versions.filter((v) => v.v.ruleId === r.id).map((v) => ({ ...v.v, createdByName: v.by }));
    return { ...r, current: vs.find((v) => v.effectiveFrom <= new Date()) ?? vs[0], versions: vs };
  });
}
