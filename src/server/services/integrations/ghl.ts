/**
 * GoHighLevel inbound integration (L2 Quantum Membership enrollment → patient).
 *
 * Authentication: HMAC-SHA256 over `${timestamp}.${rawBody}` (header x-qc-signature:
 * sha256=<hex>, x-qc-timestamp, ±5 min tolerance) or a static shared token header for
 * GHL workflow "Custom Webhook" actions. Idempotency: (provider, event_id) is unique;
 * a replayed event returns the original result. Failures are stored and can be retried.
 * The raw payload is encrypted at rest. Nothing is sent back to GoHighLevel.
 */
import { createHmac } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { withSystem, type Tx } from "../../db";
import { membershipPlans, memberships, patients, webhookEvents } from "../../db/schema";
import { blindIndex, decrypt, encrypt, normalizeEmail, normalizePhone, safeEqual, sha256Hex } from "../../crypto";
import { getSettings } from "../../settings";
import { createPatient, findDuplicates, queueDuplicateReview } from "../patients";
import { audit } from "../../audit";
import { addMonthsStr, todayStr } from "@/lib/time";
import { generateJourney, latestPublishedVersion } from "../journeys";

export const ghlPayloadSchema = z.object({
  event_id: z.string().min(3).optional(),
  type: z.string().default("membership.enrolled"),
  contact: z.object({
    id: z.string().min(1),
    firstName: z.string().optional().default(""),
    lastName: z.string().optional().default(""),
    name: z.string().optional(),
    phone: z.string().min(8),
    email: z.string().email().optional().or(z.literal("")),
    city: z.string().optional(),
    state: z.string().optional(),
  }),
  product: z.object({ name: z.string().min(2), durationMonths: z.coerce.number().int().optional() }),
  enrollment: z.object({ status: z.string().default("confirmed"), enrolledAt: z.string().optional(), startDate: z.string().optional(), orderId: z.string().optional() }).default({ status: "confirmed" }),
});

export function verifySignature(rawBody: string, headers: Headers, now = Date.now()): { ok: boolean; reason?: string } {
  const secret = process.env.GHL_WEBHOOK_SECRET;
  if (!secret) return { ok: false, reason: "Webhook secret not configured" };
  const mode = process.env.GHL_WEBHOOK_MODE || "hmac";
  if (mode === "token") {
    const token = headers.get("x-qc-webhook-token") ?? "";
    return safeEqual(token, secret) ? { ok: true } : { ok: false, reason: "Invalid token" };
  }
  const ts = headers.get("x-qc-timestamp");
  const sig = (headers.get("x-qc-signature") ?? "").replace(/^sha256=/, "");
  if (!ts || !sig) return { ok: false, reason: "Missing signature headers" };
  if (Math.abs(now / 1000 - Number(ts)) > 300) return { ok: false, reason: "Timestamp outside tolerance" };
  const expected = createHmac("sha256", secret).update(`${ts}.${rawBody}`).digest("hex");
  return safeEqual(sig, expected) ? { ok: true } : { ok: false, reason: "Signature mismatch" };
}

export function signForTesting(rawBody: string, secret: string, ts = Math.floor(Date.now() / 1000)) {
  return { "x-qc-timestamp": String(ts), "x-qc-signature": `sha256=${createHmac("sha256", secret).update(`${ts}.${rawBody}`).digest("hex")}` };
}

type Outcome = { status: "processed" | "ignored" | "duplicate" | "failed"; patientId?: string | null; message: string };

async function processPayload(tx: Tx, eventRowId: string, payload: z.infer<typeof ghlPayloadSchema>, now: Date): Promise<Outcome> {
  const settings = await getSettings(tx);
  if (!["confirmed", "paid", "active"].includes(payload.enrollment.status.toLowerCase())) return { status: "ignored", message: `Enrollment status "${payload.enrollment.status}" is not confirmed` };
  const plans = await tx.select().from(membershipPlans).where(eq(membershipPlans.isActive, true));
  const productName = payload.product.name.trim().toLowerCase();
  const isQuantum = settings.integrations.ghlProductNames.some((n) => productName.includes(n.toLowerCase())) || plans.some((p) => p.externalProductNames.some((n) => n.toLowerCase() === productName));
  if (!isQuantum) return { status: "ignored", message: `Product "${payload.product.name}" is not an L2 Quantum Membership product` };
  const plan =
    plans.find((p) => p.externalProductNames.some((n) => n.toLowerCase() === productName)) ??
    plans.find((p) => payload.product.durationMonths && p.durationMonths === payload.product.durationMonths) ??
    plans.find((p) => p.code === settings.integrations.ghlDefaultPlanCode) ??
    plans[0];
  const fullName = (payload.contact.name || `${payload.contact.firstName} ${payload.contact.lastName}`).trim();
  const enrollmentDate = (payload.enrollment.enrolledAt ?? todayStr(now)).slice(0, 10);
  const startDate = (payload.enrollment.startDate ?? enrollmentDate).slice(0, 10);

  // 1) Existing patient linked to this GHL contact → activate/extend membership.
  let [existing] = await tx.select().from(patients).where(eq(patients.ghlContactId, payload.contact.id));
  if (!existing) {
    const dups = await findDuplicates(tx, { fullName, phone: payload.contact.phone, email: payload.contact.email || null });
    const strong = dups.filter((d) => d.reasons.some((r) => r.startsWith("Same phone") || r.startsWith("Same email")));
    if (strong.length === 1) {
      [existing] = await tx.select().from(patients).where(eq(patients.id, strong[0].id));
      await tx.update(patients).set({ ghlContactId: payload.contact.id, updatedAt: now }).where(eq(patients.id, existing.id));
    } else if (dups.length) {
      await queueDuplicateReview(tx, "ghl", { fullName, phone: payload.contact.phone, email: payload.contact.email || undefined, city: payload.contact.city, state: payload.contact.state, planId: plan.id, enrollmentDate, startDate, nutritionistId: "auto", source: "ghl", ghlContactId: payload.contact.id }, dups);
      return { status: "processed", message: `Ambiguous match (${dups.length}) — queued for duplicate review` };
    }
  }
  if (existing) {
    const [m] = await tx.select().from(memberships).where(eq(memberships.patientId, existing.id)).orderBy(desc(memberships.endDate)).limit(1);
    if (m && m.externalRef && payload.enrollment.orderId && m.externalRef === payload.enrollment.orderId) return { status: "duplicate", patientId: existing.id, message: "Order already applied" };
    const newStart = m && m.endDate > startDate ? m.endDate : startDate;
    const [nm] = await tx.insert(memberships).values({ patientId: existing.id, planId: plan.id, enrollmentDate, startDate: newStart, endDate: addMonthsStr(newStart, plan.durationMonths), durationMonths: plan.durationMonths, status: "active", externalRef: payload.enrollment.orderId ?? null, createdAt: now }).returning();
    if (existing.status !== "active") {
      await tx.update(patients).set({ status: "active", updatedAt: now }).where(eq(patients.id, existing.id));
      const version = await latestPublishedVersion(tx, plan.journeyTemplateId);
      const cycles = await tx.execute<{ max: number | null }>(sql`select max(cycle_number) as max from patient_journeys where patient_id = ${existing.id}`);
      await generateJourney(tx, null, { patientId: existing.id, membershipId: nm.id, templateVersionId: version.id, cycleNumber: (cycles.rows[0]?.max ?? 0) + 1, startDate: newStart, nutritionistId: existing.assignedNutritionistId, operationsUserId: null }, now);
    }
    await audit(tx, null, { action: "ghl.membership", entityType: "patient", entityId: existing.id, summary: `GoHighLevel: membership ${plan.code} recorded for ${existing.patientCode} (webhook ${eventRowId})` });
    return { status: "processed", patientId: existing.id, message: `Updated existing patient ${existing.patientCode} with ${plan.name}` };
  }
  const res = await createPatient(tx, null, {
    fullName, phone: payload.contact.phone, email: payload.contact.email || undefined, city: payload.contact.city, state: payload.contact.state,
    planId: plan.id, enrollmentDate, startDate, nutritionistId: "auto", source: "ghl", ghlContactId: payload.contact.id,
    consent: { careDataProcessing: "pending", whatsapp: false, email: false },
  }, now);
  await tx.update(memberships).set({ externalRef: payload.enrollment.orderId ?? null }).where(eq(memberships.id, res.membership.id));
  return { status: "processed", patientId: res.patient.id, message: `Created ${res.patient.patientCode}, ${res.tasksCreated} tasks, ${res.assignedTo ? "assigned" : "awaiting assignment"}` };
}

/** Entry point used by the webhook route (signature already verified). */
export async function handleGhlWebhook(rawBody: string, now = new Date()) {
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return { httpStatus: 400, body: { error: "Invalid JSON" } };
  }
  const parsed = ghlPayloadSchema.safeParse(json);
  const eventId = (json as { event_id?: string })?.event_id || `sha256:${sha256Hex(rawBody)}`;
  if (!parsed.success) {
    await withSystem(async (tx) => {
      await tx.insert(webhookEvents).values({ provider: "ghl", eventId, payloadEnc: encrypt(rawBody)!, status: "failed", attempts: 1, error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") }).onConflictDoNothing();
    });
    return { httpStatus: 422, body: { error: "Payload validation failed", issues: parsed.error.issues.map((i) => i.path.join(".")) } };
  }
  const claim = await withSystem(async (tx) => {
    const [row] = await tx.insert(webhookEvents).values({ provider: "ghl", eventId, eventType: parsed.data.type, payloadEnc: encrypt(rawBody)!, status: "received" }).onConflictDoNothing().returning();
    if (row) return { row, replay: false as const };
    const [prev] = await tx.select().from(webhookEvents).where(and(eq(webhookEvents.provider, "ghl"), eq(webhookEvents.eventId, eventId)));
    return { row: prev, replay: true as const };
  });
  if (claim.replay && claim.row.status !== "failed") {
    return { httpStatus: 200, body: { ok: true, duplicate: true, status: claim.row.status, patientId: claim.row.patientId } };
  }
  return runEvent(claim.row.id, parsed.data, now);
}

async function runEvent(eventRowId: string, payload: z.infer<typeof ghlPayloadSchema>, now: Date) {
  try {
    const outcome = await withSystem(async (tx) => {
      const o = await processPayload(tx, eventRowId, payload, now);
      await tx.update(webhookEvents).set({ status: o.status === "duplicate" ? "duplicate" : o.status, patientId: o.patientId ?? null, processedAt: now, error: null, attempts: 1 }).where(eq(webhookEvents.id, eventRowId));
      return o;
    });
    return { httpStatus: 200, body: { ok: true, ...outcome } };
  } catch (e) {
    const msg = String((e as Error).message ?? e).slice(0, 500);
    await withSystem(async (tx) => {
      const [r] = await tx.select().from(webhookEvents).where(eq(webhookEvents.id, eventRowId));
      await tx.update(webhookEvents).set({ status: "failed", error: msg, attempts: (r?.attempts ?? 0) + 1 }).where(eq(webhookEvents.id, eventRowId));
    });
    // 500 lets the sender retry; our idempotency key makes retries safe.
    return { httpStatus: 500, body: { error: "Processing failed; safe to retry", detail: msg } };
  }
}

/** Admin action: re-run a failed event from its stored (encrypted) payload. */
export async function retryWebhookEvent(eventRowId: string, now = new Date()) {
  const row = await withSystem(async (tx) => (await tx.select().from(webhookEvents).where(eq(webhookEvents.id, eventRowId)))[0]);
  if (!row) throw new Error("Event not found");
  if (row.status !== "failed") throw new Error("Only failed events can be retried");
  const parsed = ghlPayloadSchema.safeParse(JSON.parse(decrypt(row.payloadEnc) ?? "{}"));
  if (!parsed.success) throw new Error("Stored payload is invalid and cannot be retried");
  return runEvent(row.id, parsed.data, now);
}

export { blindIndex, normalizeEmail, normalizePhone };
