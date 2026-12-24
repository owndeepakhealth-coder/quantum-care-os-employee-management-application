import { withActor } from "@/server/db";
import { json, withApiActor } from "@/server/api";
import { buildReport, REPORTS, toCsv, toPdf, type ReportKey } from "@/server/services/reports";
import { getSettings } from "@/server/settings";
import { endOfDay, startOfMonth, zoned, todayStr, fmtDate } from "@/lib/time";
import { audit } from "@/server/audit";

export async function GET(req: Request, { params }: { params: Promise<{ report: string }> }) {
  const { report } = await params;
  const url = new URL(req.url);
  const q = (k: string) => url.searchParams.get(k) || undefined;
  return withApiActor(req, async (actor) => {
    if (!(report in REPORTS)) return json({ error: "Unknown report" }, 404);
    const from = q("from") ? zoned(q("from")!) : startOfMonth();
    const to = q("to") ? endOfDay(zoned(q("to")!)) : endOfDay();
    const format = q("format") === "pdf" ? "pdf" : "csv";
    const { table, orgName } = await withActor(actor, async (tx) => {
      const t = await buildReport(tx, actor, report as ReportKey, { from, to, teamId: q("teamId"), nutritionistId: q("nutritionistId"), planId: q("planId"), phase: q("phase"), status: q("status") });
      await audit(tx, actor, { action: "report.export", entityType: "report", entityId: report, summary: `Exported ${REPORTS[report as ReportKey]} (${format.toUpperCase()}, ${t.rows.length} rows)` });
      return { table: t, orgName: (await getSettings(tx)).org.name };
    });
    const name = `quantum-${report}-${todayStr()}`;
    if (format === "csv") return new Response(toCsv(table), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.csv"`, "Cache-Control": "no-store" } });
    const pdf = await toPdf(table, { orgName, generatedBy: actor.name, filtersLabel: `Period ${fmtDate(from)} - ${fmtDate(to)}.` });
    return new Response(new Uint8Array(pdf), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name}.pdf"`, "Cache-Control": "no-store" } });
  });
}
