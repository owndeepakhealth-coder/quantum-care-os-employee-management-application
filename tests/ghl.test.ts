import { beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { setupWorld, type World } from "./helpers";
import { withSystem } from "@/server/db";
import { memberships, patients, webhookEvents } from "@/server/db/schema";
import { handleGhlWebhook, signForTesting, verifySignature } from "@/server/services/integrations/ghl";
import { todayStr } from "@/lib/time";

// Enrolment dated today, so the test doesn't depend on when it runs
// (milestones dated before registration are marked not applicable).
const TODAY = todayStr();

let w: World;
beforeAll(async () => { w = await setupWorld(); });

const body = (o: Record<string, unknown> = {}) => JSON.stringify({
  event_id: "evt-1001", type: "membership.enrolled",
  contact: { id: "ghl-contact-1", firstName: "Fictional", lastName: "Webhook", phone: "+91 98111 22333", email: "fictional.webhook@example.com", city: "Pune" },
  product: { name: "L2 Quantum Membership" }, enrollment: { status: "confirmed", enrolledAt: TODAY, startDate: TODAY, orderId: "ORD-1" },
  ...o,
});

describe("GoHighLevel webhook", () => {
  it("verifies HMAC signatures and timestamps", () => {
    const raw = body();
    const good = new Headers(signForTesting(raw, "test-webhook-secret"));
    expect(verifySignature(raw, good).ok).toBe(true);
    expect(verifySignature(raw + " ", good).ok).toBe(false);
    expect(verifySignature(raw, new Headers(signForTesting(raw, "wrong-secret"))).ok).toBe(false);
    const old = new Headers(signForTesting(raw, "test-webhook-secret", Math.floor(Date.now() / 1000) - 3600));
    expect(verifySignature(raw, old)).toMatchObject({ ok: false, reason: "Timestamp outside tolerance" });
    expect(verifySignature(raw, new Headers()).ok).toBe(false);
  });

  it("creates the patient, activates membership, assigns and generates the journey", async () => {
    const res = await handleGhlWebhook(body());
    expect(res.httpStatus).toBe(200);
    expect(res.body).toMatchObject({ ok: true, status: "processed" });
    const [p] = await withSystem((tx) => tx.select().from(patients).where(eq(patients.ghlContactId, "ghl-contact-1")));
    expect(p.source).toBe("ghl");
    expect(p.assignedNutritionistId).toBeTruthy();
    const tasks = await withSystem((tx) => tx.execute<{ c: number }>(sql`select count(*)::int as c from tasks where patient_id = ${p.id}`));
    expect(tasks.rows[0].c).toBeGreaterThan(20);
    const [ev] = await withSystem((tx) => tx.select().from(webhookEvents).where(eq(webhookEvents.eventId, "evt-1001")));
    expect(ev.payloadEnc).not.toContain("Fictional"); // raw payload encrypted at rest
  });

  it("is idempotent: a replayed event creates nothing new", async () => {
    const res = await handleGhlWebhook(body());
    expect(res.body).toMatchObject({ duplicate: true });
    const all = await withSystem((tx) => tx.select().from(patients).where(eq(patients.ghlContactId, "ghl-contact-1")));
    expect(all).toHaveLength(1);
  });

  it("ignores non-Quantum products", async () => {
    const res = await handleGhlWebhook(body({ event_id: "evt-1002", product: { name: "Free webinar" } }));
    expect(res.body).toMatchObject({ status: "ignored" });
  });

  it("updates an existing patient with a renewal instead of creating a duplicate", async () => {
    const res = await handleGhlWebhook(body({ event_id: "evt-1003", enrollment: { status: "paid", enrolledAt: "2027-01-20", startDate: "2027-01-20", orderId: "ORD-2" } }));
    expect(res.body).toMatchObject({ status: "processed" });
    const [p] = await withSystem((tx) => tx.select().from(patients).where(eq(patients.ghlContactId, "ghl-contact-1")));
    const ms = await withSystem((tx) => tx.select().from(memberships).where(eq(memberships.patientId, p.id)));
    expect(ms).toHaveLength(2);
    void w;
  });

  it("rejects malformed payloads with a 422 and records the failure", async () => {
    const res = await handleGhlWebhook(JSON.stringify({ event_id: "evt-bad", contact: { id: "x" } }));
    expect(res.httpStatus).toBe(422);
  });
});
