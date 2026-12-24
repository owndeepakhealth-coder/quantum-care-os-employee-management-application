import { beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { setupWorld, T0, type World } from "./helpers";
import { withActor, withSystem } from "@/server/db";
import { employeeWallets, pointTransactions, redemptionRequests } from "@/server/db/schema";
import { postLedger, getWallet, verifyLedger } from "@/server/services/rewards";
import { approveRedemption, markPaid, markProcessing, rejectRedemption, requestRedemption } from "@/server/services/redemptions";
import { pgCode } from "@/server/errors";

let w: World;
beforeAll(async () => {
  w = await setupWorld();
  await withSystem((tx) => postLedger(tx, { employeeId: w.actors.nutA1.id, entryType: "award_confirmed", points: 1000, reason: "Test balance", idempotencyKey: "seed-balance-nutA1" }, T0));
  await withSystem((tx) => postLedger(tx, { employeeId: w.actors.nutA2.id, entryType: "award_confirmed", points: 2500, reason: "Test balance", idempotencyKey: "seed-balance-nutA2" }, T0));
});

const wallet = (id: string) => withSystem((tx) => getWallet(tx, id));
const req = (who: string, amountRupees: number, key: string) => withActor(w.actors[who], (tx) => requestRedemption(tx, w.actors[who], { amountRupees, idempotencyKey: key }, T0));

describe("redemption requests", () => {
  it("reserves points so they cannot be spent twice (example from the brief: 2,500 pts → request ₹1,500)", async () => {
    const r = await req("nutA2", 1500, "brief-example-1");
    expect(r.request.points).toBe(1500);
    expect(r.request.amountPaise).toBe(150000);
    expect(r.request.status).toBe("requested");
    const wl = await wallet(w.actors.nutA2.id);
    expect(wl.availablePoints).toBe(1000);
    expect(wl.reservedPoints).toBe(1500);
  });

  it("is idempotent for the same request key", async () => {
    const a = await req("nutA2", 500, "same-key-01");
    const b = await req("nutA2", 500, "same-key-01");
    expect(b.duplicate).toBe(true);
    expect(b.request.id).toBe(a.request.id);
    expect((await wallet(w.actors.nutA2.id)).reservedPoints).toBe(2000);
  });

  it("prevents double redemption under concurrency", async () => {
    const results = await Promise.allSettled([req("nutA1", 700, "concurrent-1"), req("nutA1", 700, "concurrent-2"), req("nutA1", 700, "concurrent-3")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected").every((r) => /Insufficient/.test(String((r as PromiseRejectedResult).reason?.message)))).toBe(true);
    const wl = await wallet(w.actors.nutA1.id);
    expect(wl.availablePoints).toBe(300);
    expect(wl.reservedPoints).toBe(700);
  });

  it("enforces the minimum and the available balance", async () => {
    await expect(req("nutA1", 100, "too-small-key")).rejects.toThrow(/Minimum redemption/);
    await expect(req("nutA1", 600, "too-big-key")).rejects.toThrow(/Insufficient/);
  });

  it("the database refuses any posting that would overdraw a wallet", async () => {
    let code: string | undefined;
    try {
      await withSystem((tx) => postLedger(tx, { employeeId: w.actors.nutA1.id, entryType: "reserve", points: 5000, reason: "bypass attempt", idempotencyKey: "overdraw" }, T0));
    } catch (e) { code = pgCode(e); }
    expect(code).toBe("23514");
  });
});

describe("approval and payout state machine", () => {
  it("approve → processing → paid moves reserved points to redeemed and records the payout", async () => {
    const [r] = await withSystem((tx) => tx.select().from(redemptionRequests).where(eq(redemptionRequests.idempotencyKey, "brief-example-1")));
    await expect(withActor(w.actors.tlA, (tx) => approveRedemption(tx, w.actors.tlA, r.id, {}, T0))).rejects.toThrow();
    await withActor(w.actors.admin, (tx) => approveRedemption(tx, w.actors.admin, r.id, { note: "OK" }, T0));
    await withActor(w.actors.admin, (tx) => markProcessing(tx, w.actors.admin, r.id, "upi", T0));
    await withActor(w.actors.admin, (tx) => markPaid(tx, w.actors.admin, r.id, { method: "upi", paymentReference: "UTR-TEST-001", paidAt: T0 }, T0));
    const wl = await wallet(w.actors.nutA2.id);
    expect(wl.redeemedPoints).toBe(1500);
    expect(wl.reservedPoints).toBe(500);
    // Paying twice is impossible.
    await expect(withActor(w.actors.admin, (tx) => markPaid(tx, w.actors.admin, r.id, { method: "upi", paymentReference: "UTR-TEST-002", paidAt: T0 }, T0))).rejects.toThrow(/cannot be marked as paid/);
    expect((await wallet(w.actors.nutA2.id)).redeemedPoints).toBe(1500);
  });

  it("rejection releases reserved points back to the employee", async () => {
    const [r] = await withSystem((tx) => tx.select().from(redemptionRequests).where(eq(redemptionRequests.idempotencyKey, "same-key-01")));
    await withActor(w.actors.admin, (tx) => rejectRedemption(tx, w.actors.admin, r.id, "Please resubmit after month end.", T0));
    const wl = await wallet(w.actors.nutA2.id);
    expect(wl.reservedPoints).toBe(0);
    expect(wl.availablePoints).toBe(1000);
    await expect(withActor(w.actors.admin, (tx) => approveRedemption(tx, w.actors.admin, r.id, {}, T0))).rejects.toThrow(/Cannot move/);
  });

  it("the database blocks invalid transitions even if the service layer is bypassed", async () => {
    const [r] = await withSystem((tx) => tx.select().from(redemptionRequests).where(eq(redemptionRequests.idempotencyKey, "brief-example-1")));
    let code: string | undefined;
    try { await withSystem((tx) => tx.update(redemptionRequests).set({ status: "requested" }).where(eq(redemptionRequests.id, r.id))); } catch (e) { code = pgCode(e); }
    expect(code).toBe("23514");
    try { await withSystem((tx) => tx.update(redemptionRequests).set({ points: 1 }).where(eq(redemptionRequests.id, r.id))); } catch (e) { code = pgCode(e); }
    expect(code).toBe("23514");
  });
});

describe("tamper evidence", () => {
  it("detects a modified ledger row via the hash chain", async () => {
    expect((await withSystem((tx) => verifyLedger(tx))).ok).toBe(true);
    // Simulate a privileged attacker: disable the append-only trigger and edit a row directly.
    await withSystem(async (tx) => {
      await tx.execute(sql`alter table point_transactions disable trigger point_transactions_append_only`);
      await tx.execute(sql`update point_transactions set points = 99999 where idempotency_key = 'seed-balance-nutA1'`);
      await tx.execute(sql`alter table point_transactions enable trigger point_transactions_append_only`);
    });
    const v = await withSystem((tx) => verifyLedger(tx));
    expect(v.ok).toBe(false);
    expect(v.problems.some((p) => p.includes("hash mismatch"))).toBe(true);
    void employeeWallets; void pointTransactions;
  });
});
