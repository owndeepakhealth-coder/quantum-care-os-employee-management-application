/** CSV patient import with validation preview, duplicate detection and per-row isolation. */
import Papa from "papaparse";
import { eq, sql } from "drizzle-orm";
import { withActor, type Actor, type Tx } from "../db";
import { membershipPlans, users } from "../db/schema";
import { requirePermission } from "../auth/permissions";
import { invalid } from "../errors";
import { createPatient, DuplicateFoundError, findDuplicates, patientInputSchema, queueDuplicateReview, type PatientInput } from "./patients";
import { audit } from "../audit";

export const CSV_COLUMNS = ["full_name", "phone", "email", "age", "gender", "city", "state", "preferred_language", "plan_code", "enrollment_date", "start_date", "nutritionist_email", "dietary_preference", "goals", "care_consent"] as const;

export const CSV_TEMPLATE = CSV_COLUMNS.join(",") + "\n" + "Asha Kulkarni (fictional),+91 98200 00001,asha@example.com,52,female,Pune,Maharashtra,Marathi,QM-3M,2026-11-01,2026-11-02,,vegetarian,Reduce post-meal sugar spikes;Walk 30 minutes daily,granted\n";

export type PreviewRow = { line: number; status: "ok" | "error" | "duplicate"; name: string; message: string; input?: PatientInput };

export async function previewImport(tx: Tx, actor: Actor, csvText: string): Promise<PreviewRow[]> {
  await requirePermission(tx, actor, "patients.import");
  const parsed = Papa.parse<Record<string, string>>(csvText.trim(), { header: true, skipEmptyLines: true, transformHeader: (h) => h.trim().toLowerCase() });
  if (parsed.errors.length && !parsed.data.length) throw invalid(`Could not read CSV: ${parsed.errors[0].message}`);
  if (parsed.data.length > 500) throw invalid("Import at most 500 rows at a time.");
  const missingCols = ["full_name", "phone", "plan_code", "enrollment_date", "start_date"].filter((c) => !parsed.meta.fields?.includes(c));
  if (missingCols.length) throw invalid(`Missing required columns: ${missingCols.join(", ")}`);
  const plans = await tx.select().from(membershipPlans);
  const nutritionists = await tx.select({ id: users.id, email: users.email }).from(users).where(sql`${users.role} in ('nutritionist','team_leader') and ${users.isActive}`);
  const seenPhones = new Set<string>();
  const out: PreviewRow[] = [];
  for (const [i, r] of parsed.data.entries()) {
    const line = i + 2;
    const plan = plans.find((p) => p.code.toLowerCase() === (r.plan_code ?? "").trim().toLowerCase());
    const nut = r.nutritionist_email ? nutritionists.find((n) => n.email.toLowerCase() === r.nutritionist_email.trim().toLowerCase()) : null;
    if (!plan) { out.push({ line, status: "error", name: r.full_name ?? "", message: `Unknown plan_code "${r.plan_code ?? ""}"` }); continue; }
    if (r.nutritionist_email && !nut) { out.push({ line, status: "error", name: r.full_name ?? "", message: `Unknown nutritionist_email "${r.nutritionist_email}"` }); continue; }
    const input: PatientInput = {
      fullName: r.full_name ?? "", phone: r.phone ?? "", email: r.email || undefined, age: r.age || undefined, gender: r.gender || undefined, city: r.city || undefined,
      state: r.state || undefined, preferredLanguage: r.preferred_language || undefined, dietaryPreference: r.dietary_preference || undefined,
      goals: (r.goals ?? "").split(";").map((g) => g.trim()).filter(Boolean), planId: plan.id, enrollmentDate: (r.enrollment_date ?? "").trim(), startDate: (r.start_date ?? "").trim(),
      nutritionistId: nut?.id ?? "auto", consent: { careDataProcessing: (r.care_consent ?? "").trim().toLowerCase() === "granted" ? "granted" : "pending", whatsapp: false, email: false }, source: "csv",
    };
    const v = patientInputSchema.safeParse(input);
    if (!v.success) { out.push({ line, status: "error", name: input.fullName, message: v.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ") }); continue; }
    const phoneKey = (input.phone ?? "").replace(/\D/g, "").slice(-10);
    if (seenPhones.has(phoneKey)) { out.push({ line, status: "duplicate", name: input.fullName, message: "Same phone appears earlier in this file", input }); continue; }
    seenPhones.add(phoneKey);
    const dups = await findDuplicates(tx, { fullName: input.fullName, phone: input.phone, email: input.email ?? null, age: v.data.age ?? null });
    if (dups.length) out.push({ line, status: "duplicate", name: input.fullName, message: `Matches ${dups.map((d) => `${d.patientCode} (${d.reasons.join(", ")})`).join("; ")} — will be sent to duplicate review`, input });
    else out.push({ line, status: "ok", name: input.fullName, message: `${plan.name}${nut ? ` · ${nut.email}` : " · workload allocation"}`, input });
  }
  return out;
}

export async function commitImport(actor: Actor, csvText: string, now = new Date()) {
  const preview = await withActor(actor, (tx) => previewImport(tx, actor, csvText));
  const results: { line: number; name: string; result: "created" | "review" | "error"; message: string }[] = [];
  for (const row of preview) {
    if (row.status === "error" || !row.input) { results.push({ line: row.line, name: row.name, result: "error", message: row.message }); continue; }
    try {
      if (row.status === "duplicate") {
        await withActor(actor, async (tx) => {
          const dups = await findDuplicates(tx, { fullName: row.input!.fullName, phone: row.input!.phone, email: row.input!.email ?? null });
          await queueDuplicateReview(tx, "csv", row.input as Record<string, unknown>, dups);
        });
        results.push({ line: row.line, name: row.name, result: "review", message: "Queued for duplicate review" });
        continue;
      }
      const res = await withActor(actor, (tx) => createPatient(tx, actor, row.input!, now));
      results.push({ line: row.line, name: row.name, result: "created", message: `${res.patient.patientCode} · ${res.tasksCreated} tasks` });
    } catch (e) {
      results.push({ line: row.line, name: row.name, result: e instanceof DuplicateFoundError ? "review" : "error", message: (e as Error).message });
    }
  }
  await withActor(actor, (tx) => audit(tx, actor, { action: "patient.import", entityType: "import", summary: `CSV import: ${results.filter((r) => r.result === "created").length} created, ${results.filter((r) => r.result === "review").length} to review, ${results.filter((r) => r.result === "error").length} errors` }));
  return results;
}

export { eq };
