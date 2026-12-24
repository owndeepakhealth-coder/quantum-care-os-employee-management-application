import { load } from "@/server/page";
import { buildReport, REPORTS, type ReportKey } from "@/server/services/reports";
import { lookups } from "@/server/services/lookups";
import { requirePermission, can } from "@/server/auth/permissions";
import { PageHeader, TabLinks } from "@/components/common";
import { FilterBar } from "@/components/dashboard/filter-bar";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Download } from "lucide-react";
import { endOfDay, startOfMonth, zoned, todayStr, dateStr } from "@/lib/time";

export const metadata = { title: "Reports" };

export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const key = (sp.tab && sp.tab in REPORTS ? sp.tab : "patients") as ReportKey;
  const from = sp.from ? zoned(sp.from) : startOfMonth();
  const to = sp.to ? endOfDay(zoned(sp.to)) : endOfDay();
  const { data } = await load(async (tx, actor) => {
    await requirePermission(tx, actor, "reports.view");
    const admin = await can(tx, actor, "rewards.approve_redemptions");
    const table = (key === "rewards" || key === "redemptions") && !admin ? null : await buildReport(tx, actor, key, { from, to, teamId: sp.teamId || undefined, nutritionistId: sp.nutritionistId || undefined, planId: sp.planId || undefined, phase: sp.phase || undefined, status: sp.status || undefined });
    return { table, admin, lookups: await lookups(tx) };
  });
  const values = { ...sp, from: sp.from ?? dateStr(startOfMonth()), to: sp.to ?? todayStr() };
  const qs = new URLSearchParams(Object.entries(values).filter(([k, v]) => v && k !== "tab") as [string, string][]).toString();
  const tabs = (Object.entries(REPORTS) as [ReportKey, string][]).filter(([k]) => data.admin || (k !== "rewards" && k !== "redemptions")).map(([k, l]) => [k, l] as [string, string]);
  const show = key === "patients" ? ["teamId", "nutritionistId", "planId", "phase"] : key === "followups" ? ["from", "to", "teamId", "nutritionistId", "planId", "status"] : key === "performance" ? ["from", "to", "teamId", "nutritionistId"] : ["from", "to", "teamId"];
  return (
    <>
      <PageHeader title="Reports" description="Exportable operational, performance and reward reports. Exports are logged in the audit trail and contain personal data — handle per your data protection policy." />
      <TabLinks active={key} base={`/reports?${qs}`} tabs={tabs} />
      <div className="mb-4"><FilterBar values={values} lookups={data.lookups} action="/reports" show={show as never} extra={<input type="hidden" name="tab" value={key} />} /></div>
      {data.table && (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
            <div><CardTitle>{data.table.title}</CardTitle><CardDescription>{data.table.rows.length} rows{data.table.rows.length > 100 ? " · preview shows the first 100" : ""}</CardDescription></div>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" asChild><a href={`/api/reports/${key}?format=csv&${qs}`}><Download />CSV</a></Button>
              <Button size="sm" variant="outline" asChild><a href={`/api/reports/${key}?format=pdf&${qs}`}><Download />PDF</a></Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{data.table.summary.map(([k, v]) => <div key={k} className="rounded-lg bg-muted/50 p-3"><dt className="text-xs text-muted-foreground">{k}</dt><dd className="text-sm font-medium">{v}</dd></div>)}</dl>
            <Table>
              <TableHeader><TableRow>{data.table.columns.map((c) => <TableHead key={c}>{c}</TableHead>)}</TableRow></TableHeader>
              <TableBody>{data.table.rows.slice(0, 100).map((r, i) => <TableRow key={i}>{r.map((c, j) => <TableCell key={j} className="max-w-64 truncate text-xs">{String(c)}</TableCell>)}</TableRow>)}</TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </>
  );
}
