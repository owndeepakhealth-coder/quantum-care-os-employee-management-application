import { load } from "@/server/page";
import { performance, BADGES } from "@/server/services/performance";
import { PageHeader, TabLinks, Meter } from "@/components/common";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { endOfDay, startOfMonth, startOfWeek, fmtDate } from "@/lib/time";
import { num, rupees } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Trophy } from "lucide-react";

export const metadata = { title: "Leaderboard" };

export default async function LeaderboardPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const tab = (await searchParams).tab ?? "month";
  const from = tab === "week" ? startOfWeek() : startOfMonth();
  const to = endOfDay();
  // Aggregates only: no patient data is exposed on the leaderboard.
  const { actor, data } = await load(async (tx) => performance(tx, { from, to }));
  const rows = data.filter((r) => r.role !== "operations" || r.dueCount > 0);
  return (
    <>
      <PageHeader title="Leaderboard" description="Ranked on a fair composite — 40% on-time rate, 20% completion, 25% documentation quality, 15% verification pass rate — weighted by task difficulty and adjusted for workload and approved leave. Never ranked on raw volume or patient clinical outcomes." />
      <TabLinks active={tab} base="/leaderboard" tabs={[["week", "This week"], ["month", "This month"]]} />
      <p className="mb-3 text-xs text-muted-foreground">{fmtDate(from)} – {fmtDate(to)} · employees with fewer than 5 tasks due are listed but not ranked</p>
      <div className="mb-6 grid gap-3 md:grid-cols-3">
        {rows.filter((r) => r.rank && r.rank <= 3).map((r) => (
          <Card key={r.id} className={cn("relative overflow-hidden", r.rank === 1 && "border-success/50")}>
            <CardHeader><CardDescription className="flex items-center gap-1"><Trophy className="size-4 text-warning" />Rank {r.rank}</CardDescription><CardTitle className="text-lg">{r.name}</CardTitle></CardHeader>
            <CardContent className="flex items-end justify-between"><div><p className="font-heading text-3xl font-semibold tabular">{r.composite}</p><p className="text-xs text-muted-foreground">composite score</p></div><div className="flex flex-wrap justify-end gap-1">{r.badges.map((b) => <Badge key={b} variant="success">{BADGES[b as keyof typeof BADGES].name}</Badge>)}</div></CardContent>
          </Card>
        ))}
      </div>
      <Card className="py-0">
        <Table>
          <TableHeader><TableRow><TableHead className="w-12">Rank</TableHead><TableHead>Employee</TableHead><TableHead className="text-right">Patient workload</TableHead><TableHead className="text-right">Eligible tasks completed</TableHead><TableHead className="w-[14%]">On-time</TableHead><TableHead className="w-[14%]">Documentation</TableHead><TableHead className="text-right">Verified points</TableHead><TableHead className="text-right">Reward value</TableHead><TableHead className="text-right">Score</TableHead><TableHead>Badges</TableHead></TableRow></TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id} className={cn(r.id === actor.id && "bg-accent/40")}>
                <TableCell className="font-heading font-semibold tabular">{r.rank ?? "—"}</TableCell>
                <TableCell><span className="font-medium">{r.name}</span>{r.id === actor.id && <Badge variant="info" className="ml-2">You</Badge>}<span className="block text-xs text-muted-foreground">{r.teamName ?? r.role.replace("_", " ")}</span></TableCell>
                <TableCell className="text-right tabular">{r.patients}</TableCell>
                <TableCell className="text-right tabular">{r.completed}<span className="text-xs text-muted-foreground">/{r.dueCount}</span></TableCell>
                <TableCell><Meter value={r.onTimeRate} tone="info" /></TableCell>
                <TableCell><Meter value={r.docQuality === null ? null : r.docQuality / 100} /></TableCell>
                <TableCell className="text-right tabular">{num(r.verifiedPoints)}</TableCell>
                <TableCell className="text-right tabular">{rupees(r.rewardValuePaise)}</TableCell>
                <TableCell className="text-right font-medium tabular">{r.composite ?? <span className="text-xs font-normal text-muted-foreground">insufficient data</span>}</TableCell>
                <TableCell className="text-xs">{r.badges.map((b) => BADGES[b as keyof typeof BADGES].name).join(", ") || "—"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      <Card className="mt-6"><CardHeader><CardTitle>How fairness is built in</CardTitle></CardHeader><CardContent className="grid gap-3 text-sm text-muted-foreground md:grid-cols-2">
        <p><span className="font-medium text-foreground">Workload-normalised:</span> every rate is measured against the tasks actually assigned to the employee, so larger caseloads are not penalised and smaller ones are not favoured.</p>
        <p><span className="font-medium text-foreground">Task difficulty:</span> consultations and monthly reviews weigh more than quick check-ins (weights are configurable per task type).</p>
        <p><span className="font-medium text-foreground">Approved leave:</span> tasks falling on approved leave days are excluded.</p>
        <p><span className="font-medium text-foreground">Patient availability:</span> documented non-response, refusal and medically necessary escalation count as handled — never as missed.</p>
      </CardContent></Card>
    </>
  );
}
