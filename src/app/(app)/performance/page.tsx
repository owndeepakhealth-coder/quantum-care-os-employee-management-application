import { load, perms } from "@/server/page";
import { dailySeries, performance, BADGES } from "@/server/services/performance";
import { lookups } from "@/server/services/lookups";
import { ledTeamIds } from "@/server/services/assignment";
import { PageHeader, StatCard, Meter, EmptyState } from "@/components/common";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { StackedColumns } from "@/components/charts/charts";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { addDaysStr, endOfDay, fmtDate, startOfMonth, todayStr, zoned } from "@/lib/time";
import { num, pct, rupees } from "@/lib/format";
import { Award, CheckCircle2, Clock, FileCheck2, Users, Coins } from "lucide-react";
import { forbidden } from "@/server/errors";

export const metadata = { title: "Performance" };

export default async function PerformancePage({ searchParams }: { searchParams: Promise<{ employee?: string; period?: string }> }) {
  const sp = await searchParams;
  const period = sp.period ?? "30d";
  const to = endOfDay();
  const from = period === "7d" ? zoned(addDaysStr(todayStr(), -6)) : period === "month" ? startOfMonth() : period === "90d" ? zoned(addDaysStr(todayStr(), -89)) : zoned(addDaysStr(todayStr(), -29));
  const { actor, data } = await load(async (tx, actor) => {
    const p = await perms(tx, actor, ["performance.view_team"]);
    let employeeId = actor.id;
    if (sp.employee && sp.employee !== actor.id) {
      if (!p["performance.view_team"]) throw forbidden();
      if (actor.role === "team_leader") {
        const led = await ledTeamIds(tx, actor.id);
        const lk = await lookups(tx);
        const target = lk.staff.find((s) => s.id === sp.employee);
        if (!target?.teamId || !led.includes(target.teamId)) throw forbidden();
      }
      employeeId = sp.employee;
    }
    const lk = await lookups(tx);
    const [row] = await performance(tx, { from, to, employeeId });
    const series = await dailySeries(tx, employeeId, from, to);
    const led = actor.role === "team_leader" ? await ledTeamIds(tx, actor.id) : [];
    const team = p["performance.view_team"] ? await performance(tx, { from, to, teamId: actor.role === "team_leader" ? led[0] ?? null : null }) : [];
    const options = actor.role === "super_admin" ? lk.staff.filter((s) => s.role !== "super_admin") : actor.role === "team_leader" ? lk.staff.filter((s) => s.teamId && led.includes(s.teamId)) : [];
    return { row, series, team, options, name: lk.staff.find((s) => s.id === employeeId)?.name ?? actor.name, employeeId };
  });
  const r = data.row;
  return (
    <>
      <PageHeader title={data.employeeId === actor.id ? "My performance" : `Performance · ${data.name}`} description="Rates are difficulty-weighted, exclude approved leave and never penalise documented patient non-response or escalation. Clinical outcomes (glucose, HbA1c) are never used in scoring." />
      <form action="/performance" className="mb-5 flex flex-wrap items-end gap-2">
        <NativeSelect name="period" defaultValue={period} className="w-40" aria-label="Period"><option value="7d">Last 7 days</option><option value="30d">Last 30 days</option><option value="month">This month</option><option value="90d">Last 90 days</option></NativeSelect>
        {data.options.length > 0 && <NativeSelect name="employee" defaultValue={data.employeeId} className="w-56" aria-label="Employee"><option value={actor.id}>Me</option>{data.options.filter((o) => o.id !== actor.id).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</NativeSelect>}
        <Button type="submit" variant="outline">Apply</Button>
      </form>
      {r ? (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <StatCard label="Completion rate" value={pct(r.completionRate)} icon={CheckCircle2} tone="success" hint={`${r.handled}/${r.dueCount} tasks handled`} />
            <StatCard label="On-time completion" value={pct(r.onTimeRate)} icon={Clock} tone="info" hint={`${r.onTime} on time`} />
            <StatCard label="Documentation quality" value={r.docQuality === null ? "—" : Math.round(r.docQuality)} icon={FileCheck2} hint={`${r.docRecords} records · out of 100`} />
            <StatCard label="Quality reviews passed" value={pct(r.verificationPassRate)} icon={Award} hint={`${r.recognitions} recognition(s)`} />
            <StatCard label="Verified points" value={num(r.verifiedPoints)} icon={Coins} hint={`${rupees(r.rewardValuePaise)} · ${num(r.pendingPoints)} pending`} />
            <StatCard label="Assigned patients" value={num(r.patients)} icon={Users} hint={`${r.missedOpen} still open past due`} />
          </div>
          <div className="grid gap-6 xl:grid-cols-3">
            <Card className="xl:col-span-2"><CardHeader><CardTitle>Tasks handled per day</CardTitle><CardDescription>By due date · {fmtDate(from)} – {fmtDate(to)}</CardDescription></CardHeader><CardContent>{data.series.length ? <StackedColumns data={data.series.map((d) => ({ label: fmtDate(d.day).replace(/ \d{4}$/, ""), onTime: d.ontime, late: d.due - d.ontime }))} /> : <EmptyState title="No tasks due in this period" />}</CardContent></Card>
            <Card>
              <CardHeader><CardTitle>Recognition badges</CardTitle><CardDescription>Earned in this period</CardDescription></CardHeader>
              <CardContent className="space-y-2 text-sm">{(Object.keys(BADGES) as (keyof typeof BADGES)[]).map((b) => <div key={b} className={`rounded-lg border p-2.5 ${r.badges.includes(b) ? "border-success/40 bg-success/5" : "opacity-60"}`}><p className="font-medium">{r.badges.includes(b) ? "🏅 " : ""}{BADGES[b].name}</p><p className="text-xs text-muted-foreground">{BADGES[b].description}</p></div>)}</CardContent>
            </Card>
          </div>
          {data.team.length > 0 && (
            <Card className="py-0">
              <Table>
                <TableHeader><TableRow><TableHead>Employee</TableHead><TableHead className="text-right">Patients</TableHead><TableHead className="text-right">Due</TableHead><TableHead className="w-[15%]">Completion</TableHead><TableHead className="w-[15%]">On time</TableHead><TableHead className="w-[15%]">Documentation</TableHead><TableHead className="text-right">Score</TableHead></TableRow></TableHeader>
                <TableBody>{data.team.map((t) => <TableRow key={t.id}><TableCell><a href={`/performance?employee=${t.id}&period=${period}`} className="font-medium hover:underline">{t.name}</a></TableCell><TableCell className="text-right tabular">{t.patients}</TableCell><TableCell className="text-right tabular">{t.dueCount}</TableCell><TableCell><Meter value={t.completionRate} /></TableCell><TableCell><Meter value={t.onTimeRate} tone="info" /></TableCell><TableCell><Meter value={t.docQuality === null ? null : t.docQuality / 100} /></TableCell><TableCell className="text-right tabular">{t.composite ?? "—"}</TableCell></TableRow>)}</TableBody>
              </Table>
            </Card>
          )}
        </div>
      ) : <EmptyState title="No performance data" />}
    </>
  );
}
