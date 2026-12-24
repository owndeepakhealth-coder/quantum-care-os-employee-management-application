import Link from "next/link";
import { AlarmClock, BadgeIndianRupee, CalendarRange, ClipboardCheck, Download, HeartPulse, PhoneOff, Siren, UserCheck, UserPlus, UserX, Users, Wallet } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState, Meter, StatCard, StatusBadge } from "@/components/common";
import { ColumnChart } from "@/components/charts/charts";
import { FilterBar, type FilterValues } from "./filter-bar";
import { BADGES } from "@/server/services/performance";
import type { commandCenter } from "@/server/services/dashboard";
import type { Lookups } from "@/server/services/lookups";
import { fmtDate, fmtRelative } from "@/lib/time";
import { num, pct, rupees } from "@/lib/format";

type Data = Awaited<ReturnType<typeof commandCenter>>;

export function CommandCenter({ d, lookups, filters, query }: { d: Data; lookups: Lookups; filters: FilterValues; query: string }) {
  const r = d.rewards;
  return (
    <div className="space-y-6">
      <FilterBar values={filters} lookups={lookups} action="/" extra={
        <div className="ml-auto flex gap-1.5">
          <Button size="sm" variant="outline" asChild><a href={`/api/reports/patients?format=csv&${query}`}><Download />CSV</a></Button>
          <Button size="sm" variant="outline" asChild><a href={`/api/reports/patients?format=pdf&${query}`}><Download />PDF</a></Button>
        </div>
      } />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7">
        <StatCard label="Active Quantum patients" value={num(d.patients.active)} icon={Users} href="/patients" hint="Membership active" />
        <StatCard label="New enrollments this week" value={num(d.patients.newThisWeek)} icon={UserPlus} tone="info" hint={`${d.patients.newInRange} in selected period`} />
        <StatCard label="Assigned / unassigned" value={<>{num(d.patients.assigned)}<span className="text-base text-muted-foreground"> / </span><span className={d.patients.unassigned ? "text-destructive" : ""}>{d.patients.unassigned}</span></>} icon={d.patients.unassigned ? UserX : UserCheck} href="/patients?followUp=unassigned" hint="Unassigned need a nutritionist" />
        <StatCard label="Onboarding completion" value={pct(d.onboardingRate)} icon={ClipboardCheck} tone="success" hint={`${pct(d.onboardingSlaRate)} within SLA`} />
        <StatCard label="Today's follow-up completion" value={pct(d.todayCompletionRate)} icon={CalendarRange} hint={`${d.tasks.handledToday}/${d.tasks.dueToday} due today handled`} />
        <StatCard label="Overdue follow-ups" value={num(d.tasks.overdue)} icon={AlarmClock} tone={d.tasks.overdue ? "danger" : "success"} href="/patients?followUp=overdue" hint="Across all teams" />
        <StatCard label="Patients needing attention" value={num(d.patients.attention)} icon={HeartPulse} tone={d.patients.attention ? "warning" : "default"} href="/patients?followUp=escalated" hint="Overdue, escalated or at risk" />
        <StatCard label="No recent documented contact" value={num(d.patients.noRecentContact)} icon={PhoneOff} tone={d.patients.noRecentContact ? "warning" : "default"} href="/patients?followUp=no_contact" hint="Beyond the configured window" />
        <StatCard label="Open escalations" value={num(d.escalations.open)} icon={Siren} tone={d.escalations.critical ? "danger" : "default"} href="/escalations" hint={`${d.escalations.critical} high/critical · ${d.escalations.clinical} clinical`} />
        <StatCard label="Awaiting verification" value={num(d.tasks.awaitingVerification)} icon={ClipboardCheck} href="/team?tab=reviews" hint="Task evidence reviews" />
        <StatCard label="Reward liability (month)" value={rupees(r.monthAwardedPaise)} icon={BadgeIndianRupee} hint={`+ ${rupees(r.monthPendingPaise)} pending verification`} />
        <StatCard label="Outstanding wallet value" value={rupees(r.outstandingPaise)} icon={Wallet} hint="Available + reserved" />
        <StatCard label="Pending redemption approvals" value={num(r.pendingApprovals)} icon={Wallet} tone={r.pendingApprovals ? "warning" : "default"} href="/wallet?tab=approvals" hint={`${r.awaitingPayout} awaiting payout`} />
        <StatCard label="Renewals approaching" value={num(d.renewals.length)} icon={CalendarRange} href="/patients?followUp=renewal" hint="Ending within the renewal window" />
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-1">
          <CardHeader><CardTitle>New enrollments per week</CardTitle><CardDescription>Last 12 weeks · all teams</CardDescription></CardHeader>
          <CardContent>
            {d.enrollmentTrend.length ? <ColumnChart data={d.enrollmentTrend.map((w) => ({ label: fmtDate(w.week).replace(/ \d{4}$/, ""), value: w.n }))} valueName="Enrollments" /> : <EmptyState title="No enrollments yet" />}
          </CardContent>
        </Card>
        <Card className="xl:col-span-2">
          <CardHeader><CardTitle>Employee workload distribution</CardTitle><CardDescription>Active patients against capacity, open and overdue tasks</CardDescription></CardHeader>
          <CardContent>
            <Table>
              <TableHeader><TableRow><TableHead>Nutritionist</TableHead><TableHead>Team</TableHead><TableHead className="w-[30%]">Caseload</TableHead><TableHead className="text-right">Open tasks</TableHead><TableHead className="text-right">Overdue</TableHead></TableRow></TableHeader>
              <TableBody>
                {d.workloads.map((w) => (
                  <TableRow key={w.id}>
                    <TableCell className="font-medium">{w.name}{w.onLeave && <StatusBadge status="paused" label="On leave" className="ml-2" />}</TableCell>
                    <TableCell className="text-muted-foreground">{w.teamName ?? "—"}</TableCell>
                    <TableCell><div className="flex items-center gap-2"><span className="w-14 shrink-0 text-xs tabular">{w.activePatients}/{w.maxPatients}</span><Meter value={w.utilisation} tone={w.utilisation > 0.9 ? "destructive" : w.utilisation > 0.75 ? "warning" : "success"} label="Utilisation" /></div></TableCell>
                    <TableCell className="text-right tabular">{w.openTasks}</TableCell>
                    <TableCell className={`text-right tabular ${w.overdueTasks ? "font-medium text-destructive" : ""}`}>{w.overdueTasks}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle>Employee quality &amp; punctuality</CardTitle><CardDescription>Selected period (default: last 30 days) · rates are difficulty-weighted, approved leave excluded, documented non-response is not penalised</CardDescription></CardHeader>
        <CardContent>
          <Table>
            <TableHeader><TableRow><TableHead>Employee</TableHead><TableHead className="text-right">Tasks due</TableHead><TableHead className="w-[16%]">Completion</TableHead><TableHead className="w-[16%]">On time</TableHead><TableHead className="w-[16%]">Documentation</TableHead><TableHead className="text-right">Verified pts</TableHead><TableHead>Badges</TableHead></TableRow></TableHeader>
            <TableBody>
              {d.performance.map((p) => (
                <TableRow key={p.id}>
                  <TableCell><Link href={`/performance?employee=${p.id}`} className="font-medium hover:underline">{p.name}</Link><span className="block text-xs text-muted-foreground capitalize">{p.role.replace("_", " ")}{p.teamName ? ` · ${p.teamName}` : ""}</span></TableCell>
                  <TableCell className="text-right tabular">{p.dueCount}</TableCell>
                  <TableCell><Meter value={p.completionRate} label="Completion" /></TableCell>
                  <TableCell><Meter value={p.onTimeRate} tone="info" label="On time" /></TableCell>
                  <TableCell><Meter value={p.docQuality === null ? null : p.docQuality / 100} label="Documentation" /></TableCell>
                  <TableCell className="text-right tabular">{num(p.verifiedPoints)}</TableCell>
                  <TableCell className="text-xs">{p.badges.map((b) => BADGES[b as keyof typeof BADGES].name).join(", ") || "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader><CardTitle>Patients requiring attention</CardTitle><CardDescription>Matches the follow-up filter (default: overdue follow-ups)</CardDescription></CardHeader>
          <CardContent>
            {d.attentionList.length ? (
              <Table>
                <TableHeader><TableRow><TableHead>Patient</TableHead><TableHead>Nutritionist</TableHead><TableHead>Next action</TableHead><TableHead>Last contact</TableHead><TableHead className="text-right">Overdue</TableHead></TableRow></TableHeader>
                <TableBody>
                  {d.attentionList.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell><Link href={`/patients/${p.id}`} className="font-medium hover:underline">{p.fullName}</Link><span className="block text-xs text-muted-foreground">{p.patientCode} · <StatusBadge status={p.engagementStatus} /></span></TableCell>
                      <TableCell className="text-muted-foreground">{p.nutritionistName ?? "Unassigned"}</TableCell>
                      <TableCell className="max-w-56 truncate">{p.nextTaskTitle ?? "—"}</TableCell>
                      <TableCell className="text-muted-foreground">{fmtRelative(p.lastContactAt)}</TableCell>
                      <TableCell className="text-right tabular">{p.overdueCount}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : <EmptyState title="No patients match this filter" />}
          </CardContent>
        </Card>
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Monthly reward budget</CardTitle><CardDescription>Approved, processing and paid redemptions this month</CardDescription></CardHeader>
            <CardContent className="space-y-2 text-sm">
              <Meter value={r.budget.budgetPaise ? r.budget.usedPaise / r.budget.budgetPaise : null} tone={r.budget.usedPaise > r.budget.budgetPaise * 0.9 ? "warning" : "success"} label="Budget used" />
              <p className="text-xs text-muted-foreground">{rupees(r.budget.usedPaise)} of {rupees(r.budget.budgetPaise)}</p>
              <Button size="sm" variant="outline" asChild className="w-full"><Link href="/wallet?tab=approvals">Review redemptions</Link></Button>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Membership renewals approaching</CardTitle></CardHeader>
            <CardContent>
              {d.renewals.length ? (
                <ul className="space-y-2 text-sm">
                  {d.renewals.slice(0, 8).map((x) => (
                    <li key={x.m.id} className="flex justify-between gap-2"><Link href={`/patients/${x.patientId}`} className="truncate hover:underline">{x.patientName}</Link><span className="shrink-0 text-xs text-muted-foreground">{fmtDate(x.m.endDate)}</span></li>
                  ))}
                </ul>
              ) : <p className="text-sm text-muted-foreground">No memberships ending soon.</p>}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
