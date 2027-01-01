import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { setupWorld, T0, taskByKey, type World } from "./helpers";
import { withActor, withSystem } from "@/server/db";
import { patients } from "@/server/db/schema";
import { commitImport, previewImport, CSV_COLUMNS } from "@/server/services/imports";
import { dateStr } from "@/lib/time";

/** CSV patient import: parsing (quotes, commas, escaped quotes), validation, duplicates and creation. */
let w: World;
beforeAll(async () => { w = await setupWorld(); });

const header = CSV_COLUMNS.join(",");
const row = (o: Partial<Record<(typeof CSV_COLUMNS)[number], string>>) => CSV_COLUMNS.map((c) => o[c] ?? "").join(",");

describe("CSV import", () => {
  const csv = [
    header,
    row({ full_name: '"Rao, Lakshmi (fictional)"', phone: "+91 98200 11111", plan_code: "QM-3M", enrollment_date: "2026-10-28", start_date: "2026-10-28", goals: '"Walk daily; ""no sugar"" in tea"', care_consent: "granted" }),
    row({ full_name: "Unknown Plan (fictional)", phone: "+91 98200 22222", plan_code: "NOPE", enrollment_date: "2026-11-01", start_date: "2026-11-02" }),
    row({ full_name: "Same Phone (fictional)", phone: "+91 98200 11111", plan_code: "QM-3M", enrollment_date: "2026-11-01", start_date: "2026-11-02" }),
  ].join("\n");

  it("reads quoted names, commas and escaped quotes, and flags bad rows", async () => {
    const ops = w.actors.ops;
    const preview = await withActor(ops, (tx) => previewImport(tx, ops, csv));
    expect(preview.map((r) => r.status)).toEqual(["ok", "error", "duplicate"]);
    expect(preview[0].name).toBe("Rao, Lakshmi (fictional)");
    expect(preview[0].input?.goals).toEqual(["Walk daily", '"no sugar" in tea']);
    expect(preview[1].message).toMatch(/Unknown plan_code "NOPE"/);
    expect(preview[2].message).toMatch(/Same phone/);
  });

  it("refuses files without the required columns", async () => {
    const ops = w.actors.ops;
    await expect(withActor(ops, (tx) => previewImport(tx, ops, "full_name,phone\nA,1"))).rejects.toThrow(/Missing required columns/);
  });

  it("creates the patients, with the onboarding call first even for a past start date", async () => {
    const results = await commitImport(w.actors.ops, csv, T0);
    expect(results.map((r) => r.result)).toEqual(["created", "error", "review"]);
    const [p] = await withSystem((tx) => tx.select().from(patients).where(and(eq(patients.fullName, "Rao, Lakshmi (fictional)"), eq(patients.source, "csv"))));
    expect(p).toBeTruthy();
    const welcome = await taskByKey(p.id, "welcome_contact");
    expect(welcome).toBeTruthy();
    expect(dateStr(welcome.scheduledAt)).toBe("2026-11-02");
  });
});
