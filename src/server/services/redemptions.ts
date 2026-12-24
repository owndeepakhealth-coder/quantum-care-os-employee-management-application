/**
 * Cash redemption workflow. Points are reserved at request time (so they cannot be
 * spent twice), released on rejection and converted to "redeemed" only when the
 * Super Admin records a manual payout with its payment reference. No money is moved
 * by this application and no banking details are stored.
 *
 * States: requested → under_review → approved → processing → paid
 *                                  ↘ rejected          ↘ failed → processing | rejected
 */
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { asSystem, type Actor, type Tx } from "../db";
import { employeeWallets, payoutRecords, redemptionRequests, redemptionStatusHistory, users } from "../db/schema";
import { requirePermission } from "../auth/permissions";
import { conflict, forbidden, invalid, notFound } from "../errors";
import { getSettings } from "../settings";
import { postLedger } from "./rewards";
import { notify } from "./notifications";
import { audit } from "../audit";
import { startOfMonth, todayStr } from "@/lib/time";
import { rupees } from "@/lib/format";
import { randomToken } from "../crypto";

type Status = (typeof redemptionRequests.$inferSelect)["status"];

const TRANSITIONS: Record<Status, Status[]> = {
  requested: ["under_review", "approved", "rejected"],
  under_review: ["approved", "rejected"],
  approved: ["processing", "paid", "rejected"],
  processing: ["paid", "failed"],
  failed: ["processing", "rejected"],
  rejected: [],
  paid: [],
};

export function canTransition(from: Status, to: Status) {
  return TRANSITIONS[from]?.includes(to) ?? false;
}

export const redemptionRequestSchema = z.object({
  amountRupees: z.coerce.number().positive("Enter an amount").max(1_000_000),
  note: z.string().trim().max(500).optional(),
  idempotencyKey: z.string().min(8).max(100),
});

export async function requestRedemption(tx: Tx, actor: Actor, raw: z.input<typeof redemptionRequestSchema>, now = new Date()) {
  await requirePermission(tx, actor, "rewards.redeem");
  const input = redemptionRequestSchema.parse(raw);
  const settings = await getSettings(tx);
  const amountPaise = Math.round(input.amountRupees * 100);
  if (amountPaise % settings.rewards.paisePerPoint !== 0) throw invalid(`Amount must convert to whole points (1 point = ${rupees(settings.rewards.paisePerPoint, { decimals: true })}).`, { amountRupees: "Not a whole number of points" });
  const points = amountPaise / settings.rewards.paisePerPoint;
  if (points < settings.rewards.minRedemptionPoints) throw invalid(`Minimum redemption is ${settings.rewards.minRedemptionPoints} points (${rupees(settings.rewards.minRedemptionPoints * settings.rewards.paisePerPoint)}).`, { amountRupees: "Below minimum" });

  return asSystem(tx, async () => {
    const [existing] = await tx.select().from(redemptionRequests).where(eq(redemptionRequests.idempotencyKey, input.idempotencyKey));
    if (existing) {
      if (existing.employeeId !== actor.id) throw forbidden();
      return { request: existing, duplicate: true };
    }
    // Lock the wallet first: concurrent requests serialise here, and the second sees the reduced balance.
    await tx.insert(employeeWallets).values({ employeeId: actor.id }).onConflictDoNothing();
    const [wallet] = await tx.select().from(employeeWallets).where(eq(employeeWallets.employeeId, actor.id)).for("update");
    if (wallet.availablePoints < points) {
      throw conflict(`Insufficient approved points: you have ${wallet.availablePoints} available (${rupees(wallet.availablePoints * settings.rewards.paisePerPoint)}), requested ${points}.`);
    }
    const d = todayStr(now);
    const [request] = await tx
      .insert(redemptionRequests)
      .values({
        requestCode: `RD-${d.slice(2, 4)}${d.slice(5, 7)}-${randomToken(4).replace(/[^A-Za-z0-9]/g, "").slice(0, 5).toUpperCase()}`,
        employeeId: actor.id,
        points,
        amountPaise,
        ratePaisePerPoint: settings.rewards.paisePerPoint,
        employeeNote: input.note ?? null,
        idempotencyKey: input.idempotencyKey,
        requestedAt: now,
        updatedAt: now,
      })
      .returning();
    await postLedger(tx, { employeeId: actor.id, entryType: "reserve", points, reason: `Reserved for redemption ${request.requestCode}`, idempotencyKey: `reserve:${request.id}`, redemptionId: request.id, createdBy: actor.id }, now);
    await tx.insert(redemptionStatusHistory).values({ redemptionId: request.id, fromStatus: null, toStatus: "requested", actorId: actor.id, note: input.note ?? null, createdAt: now });
    const admins = await tx.select({ id: users.id }).from(users).where(and(eq(users.role, "super_admin"), eq(users.isActive, true)));
    for (const a of admins) {
      await notify(tx, { userId: a.id, category: "redemption", title: `Redemption request ${request.requestCode}: ${rupees(amountPaise)} from ${actor.name}`, body: `${points} points reserved.${input.note ? ` Note: ${input.note}` : ""}`, previewText: "A reward redemption request needs review.", link: "/wallet?tab=approvals", priority: "normal", dedupeKey: `redemption:${request.id}:new:${a.id}` }, now);
    }
    await audit(tx, actor, { action: "redemption.request", entityType: "redemption", entityId: request.id, summary: `Requested ${rupees(amountPaise)} (${points} pts) — ${request.requestCode}` });
    return { request, duplicate: false };
  });
}

async function lockForAdmin(tx: Tx, actor: Actor, id: string) {
  await requirePermission(tx, actor, "rewards.approve_redemptions");
  const [r] = await asSystem(tx, () => tx.select().from(redemptionRequests).where(eq(redemptionRequests.id, id)).for("update"));
  if (!r) throw notFound();
  if (r.employeeId === actor.id) throw forbidden("You cannot act on your own redemption request.");
  return r;
}

async function transition(tx: Tx, actor: Actor, r: typeof redemptionRequests.$inferSelect, to: Status, patch: Partial<typeof redemptionRequests.$inferInsert>, note: string | null, now: Date) {
  if (!canTransition(r.status, to)) throw invalid(`Cannot move a ${r.status.replace("_", " ")} request to ${to.replace("_", " ")}.`);
  await asSystem(tx, async () => {
    await tx.update(redemptionRequests).set({ ...patch, status: to, updatedAt: now }).where(eq(redemptionRequests.id, r.id));
    await tx.insert(redemptionStatusHistory).values({ redemptionId: r.id, fromStatus: r.status, toStatus: to, actorId: actor.id, note, createdAt: now });
  });
  const labels: Record<string, string> = { under_review: "is under review", approved: "was approved", rejected: "was not approved", processing: "is being processed", paid: "has been paid", failed: "payment failed" };
  await notify(tx, {
    userId: r.employeeId,
    category: "redemption",
    title: `Redemption ${r.requestCode} ${labels[to] ?? to}`,
    body: note ?? "",
    previewText: `Your redemption request ${labels[to] ?? "was updated"}.`,
    link: "/wallet",
    dedupeKey: `redemption:${r.id}:${to}:${now.getTime()}`,
  }, now);
  await audit(tx, actor, { action: `redemption.${to}`, entityType: "redemption", entityId: r.id, summary: `${r.requestCode}: ${r.status} → ${to}${note ? ` (${note})` : ""}`, before: { status: r.status }, after: { status: to, ...patch } });
}

export async function startReview(tx: Tx, actor: Actor, id: string, now = new Date()) {
  const r = await lockForAdmin(tx, actor, id);
  if (r.status === "under_review") return;
  await transition(tx, actor, r, "under_review", {}, null, now);
}

export async function requestClarification(tx: Tx, actor: Actor, id: string, question: string, now = new Date()) {
  if (question.trim().length < 5) throw invalid("Write the clarification you need.");
  const r = await lockForAdmin(tx, actor, id);
  if (!["requested", "under_review"].includes(r.status)) throw invalid("Clarification can only be requested before approval.");
  if (r.status === "requested") await transition(tx, actor, r, "under_review", { clarificationRequest: question.trim() }, `Clarification requested: ${question.trim()}`, now);
  else {
    await asSystem(tx, async () => {
      await tx.update(redemptionRequests).set({ clarificationRequest: question.trim(), clarificationResponse: null, updatedAt: now }).where(eq(redemptionRequests.id, id));
      await tx.insert(redemptionStatusHistory).values({ redemptionId: id, fromStatus: r.status, toStatus: r.status, actorId: actor.id, note: `Clarification requested: ${question.trim()}`, createdAt: now });
    });
    await notify(tx, { userId: r.employeeId, category: "redemption", title: `Clarification needed for ${r.requestCode}`, body: question.trim(), previewText: "Your redemption request needs clarification.", link: "/wallet", dedupeKey: `redemption:${id}:clarify:${now.getTime()}` }, now);
  }
}

export async function respondClarification(tx: Tx, actor: Actor, id: string, response: string, now = new Date()) {
  if (response.trim().length < 3) throw invalid("Write a response.");
  const [r] = await tx.select().from(redemptionRequests).where(eq(redemptionRequests.id, id));
  if (!r || r.employeeId !== actor.id) throw notFound();
  if (!r.clarificationRequest) throw invalid("No clarification was requested.");
  await asSystem(tx, async () => {
    await tx.update(redemptionRequests).set({ clarificationResponse: response.trim(), updatedAt: now }).where(eq(redemptionRequests.id, id));
    await tx.insert(redemptionStatusHistory).values({ redemptionId: id, fromStatus: r.status, toStatus: r.status, actorId: actor.id, note: `Employee response: ${response.trim()}`, createdAt: now });
    const admins = await tx.select({ id: users.id }).from(users).where(and(eq(users.role, "super_admin"), eq(users.isActive, true)));
    for (const a of admins) await notify(tx, { userId: a.id, category: "redemption", title: `${actor.name} responded on ${r.requestCode}`, body: response.trim(), previewText: "An employee responded to a clarification request.", link: "/wallet?tab=approvals", dedupeKey: `redemption:${id}:resp:${now.getTime()}:${a.id}` }, now);
  });
}

export async function monthlyBudgetUsage(tx: Tx, now = new Date()) {
  const settings = await getSettings(tx);
  const [r] = await asSystem(tx, () =>
    tx
      .select({ used: sql<number>`coalesce(sum(${redemptionRequests.amountPaise}), 0)::int` })
      .from(redemptionRequests)
      .where(and(inArray(redemptionRequests.status, ["approved", "processing", "paid"]), gte(redemptionRequests.decidedAt, startOfMonth(now)))),
  );
  return { usedPaise: r?.used ?? 0, budgetPaise: settings.rewards.monthlyBudgetPaise };
}

export async function approveRedemption(tx: Tx, actor: Actor, id: string, input: { note?: string; overrideBudget?: boolean }, now = new Date()) {
  const r = await lockForAdmin(tx, actor, id);
  const budget = await monthlyBudgetUsage(tx, now);
  if (budget.usedPaise + r.amountPaise > budget.budgetPaise && !input.overrideBudget) {
    throw invalid(`Approving this would exceed the monthly reward budget (${rupees(budget.usedPaise)} of ${rupees(budget.budgetPaise)} used). Tick "override budget" and document why to proceed.`);
  }
  if (input.overrideBudget && (input.note ?? "").trim().length < 10) throw invalid("Document the reason for overriding the monthly budget.");
  await transition(tx, actor, r, "approved", { decidedBy: actor.id, decidedAt: now, adminNote: input.note ?? null }, input.note ?? null, now);
}

export async function rejectRedemption(tx: Tx, actor: Actor, id: string, reason: string, now = new Date()) {
  if (reason.trim().length < 10) throw invalid("Give the employee a clear reason (10+ characters).");
  const r = await lockForAdmin(tx, actor, id);
  await transition(tx, actor, r, "rejected", { decidedBy: actor.id, decidedAt: now, rejectionReason: reason.trim() }, reason.trim(), now);
  await postLedger(tx, { employeeId: r.employeeId, entryType: "release", points: r.points, reason: `Released — redemption ${r.requestCode} rejected`, idempotencyKey: `release:${r.id}`, redemptionId: r.id, createdBy: actor.id }, now);
}

export const payoutSchema = z.object({
  method: z.enum(["bank_transfer", "upi", "payroll", "cash", "cheque"]),
  paymentReference: z.string().trim().min(3, "Payment reference is required").max(120),
  paidAt: z.coerce.date(),
});

export async function markProcessing(tx: Tx, actor: Actor, id: string, method: string, now = new Date()) {
  const r = await lockForAdmin(tx, actor, id);
  await transition(tx, actor, r, "processing", {}, `Payout initiated via ${method.replace("_", " ")}`, now);
  await asSystem(tx, () => tx.insert(payoutRecords).values({ redemptionId: r.id, amountPaise: r.amountPaise, method, status: "processing", recordedBy: actor.id, createdAt: now }));
}

/** Records a manual payout (made outside this application) and converts reserved points to redeemed. */
export async function markPaid(tx: Tx, actor: Actor, id: string, raw: z.input<typeof payoutSchema>, now = new Date()) {
  const input = payoutSchema.parse(raw);
  if (input.paidAt.getTime() > now.getTime() + 60_000) throw invalid("Payment date cannot be in the future.");
  const r = await lockForAdmin(tx, actor, id);
  if (!canTransition(r.status, "paid")) throw invalid(`A ${r.status.replace("_", " ")} request cannot be marked as paid.`);
  await asSystem(tx, async () => {
    const [processing] = await tx.select().from(payoutRecords).where(and(eq(payoutRecords.redemptionId, r.id), eq(payoutRecords.status, "processing")));
    if (processing) {
      await tx.update(payoutRecords).set({ status: "paid", method: input.method, paymentReference: input.paymentReference, paidAt: input.paidAt }).where(eq(payoutRecords.id, processing.id));
    } else {
      await tx.insert(payoutRecords).values({ redemptionId: r.id, amountPaise: r.amountPaise, method: input.method, paymentReference: input.paymentReference, status: "paid", paidAt: input.paidAt, recordedBy: actor.id, createdAt: now });
    }
  });
  await transition(tx, actor, r, "paid", {}, `Paid via ${input.method.replace("_", " ")} — ref ${input.paymentReference}`, now);
  await postLedger(tx, { employeeId: r.employeeId, entryType: "redeem", points: r.points, reason: `Redeemed — ${r.requestCode} paid (ref ${input.paymentReference})`, idempotencyKey: `redeem:${r.id}`, redemptionId: r.id, createdBy: actor.id }, now);
}

export async function markFailed(tx: Tx, actor: Actor, id: string, reason: string, now = new Date()) {
  if (reason.trim().length < 5) throw invalid("Describe why the payment failed.");
  const r = await lockForAdmin(tx, actor, id);
  await transition(tx, actor, r, "failed", {}, reason.trim(), now);
  await asSystem(tx, () => tx.update(payoutRecords).set({ status: "failed", failureReason: reason.trim() }).where(and(eq(payoutRecords.redemptionId, r.id), eq(payoutRecords.status, "processing"))));
}

export async function listRedemptions(tx: Tx, actor: Actor, scope: "mine" | "all") {
  if (scope === "all") await requirePermission(tx, actor, "rewards.approve_redemptions");
  const rows = await tx
    .select({ r: redemptionRequests, employeeName: users.fullName })
    .from(redemptionRequests)
    .innerJoin(users, eq(users.id, redemptionRequests.employeeId))
    .where(scope === "mine" ? eq(redemptionRequests.employeeId, actor.id) : undefined)
    .orderBy(desc(redemptionRequests.requestedAt))
    .limit(200);
  const ids = rows.map((r) => r.r.id);
  const history = ids.length ? await tx.select({ h: redemptionStatusHistory, actorName: users.fullName }).from(redemptionStatusHistory).leftJoin(users, eq(users.id, redemptionStatusHistory.actorId)).where(inArray(redemptionStatusHistory.redemptionId, ids)).orderBy(redemptionStatusHistory.createdAt) : [];
  const payouts = ids.length ? await tx.select().from(payoutRecords).where(inArray(payoutRecords.redemptionId, ids)) : [];
  return rows.map((r) => ({
    ...r.r,
    employeeName: r.employeeName,
    history: history.filter((h) => h.h.redemptionId === r.r.id).map((h) => ({ ...h.h, actorName: h.actorName })),
    payouts: payouts.filter((p) => p.redemptionId === r.r.id),
  }));
}
