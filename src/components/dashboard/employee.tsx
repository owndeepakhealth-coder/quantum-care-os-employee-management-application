import Link from "next/link";
import { AlarmClock, BellRing, CalendarCheck2, CalendarClock, CheckCheck, Coins, HeartHandshake, Hourglass, ListTodo, PhoneMissed, Sparkles, Users, Wallet } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { EmptyState, Meter, Section, StatCard } from "@/components/common";
import { TaskCard } from "@/components/tasks/task-card";
import { PatientCard } from "@/components/patients/patient-card";
import { BADGES } from "@/server/services/performance";
import { fmtDate, fmtDateTime } from "@/lib/time";
import { num, rupees } from "@/lib/format";
import type { employeeDashboard } from "@/server/services/dashboard";
import type { TaskCardData } from "@/components/tasks/task-card";

type Data = Awaited<ReturnType<typeof employeeDashboard>>;

export function EmployeeDashboard({ d, cards, upcoming, firstName, showPatients = true }: { d: Data; cards: TaskCardData[]; upcoming: TaskCardData[]; firstName: string; showPatients?: boolean }) {
  const c = d.counts;
  const p = d.performance;
  return (
    <div className="space-y-8">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard label="Assigned patients" value={num(c.total)} icon={Users} href="/patients" hint="Active" />
        <StatCard label="Awaiting onboarding" value={num(c.awaitingOnboarding)} icon={HeartHandshake} tone={c.awaitingOnboarding ? "info" : "default"} href="/patients?followUp=onboarding" hint="Onboarding open" />
        <StatCard label="Today's follow-ups" value={num(c.todayTotal)} icon={CalendarCheck2} href="/tasks" hint={`${c.todayOpen} still open`} />
        <StatCard label="Overdue follow-ups" value={num(c.overdue)} icon={AlarmClock} tone={c.overdue ? "danger" : "success"} href="/tasks?scope=overdue" hint={c.overdue ? "Act or reschedule" : "All caught up"} />
        <StatCard label="Upcoming consultations" value={num(c.upcomingConsultations)} icon={CalendarClock} href="/calendar" hint="Next 7 days" />
        <StatCard label="Not responding" value={num(c.notResponded)} icon={PhoneMissed} tone={c.notResponded ? "warning" : "default"} href="/patients?followUp=unresponsive" hint="At risk / unresponsive" />
        <StatCard label="Need attention" value={num(c.attention)} icon={BellRing} tone={c.attention ? "warning" : "default"} href="/patients?followUp=overdue" hint="Overdue, escalated or at risk" />
        <StatCard label="Completed today" value={num(c.completedToday)} icon={CheckCheck} tone="success" hint="With documented outcome" />
        <StatCard label="Pending tasks" value={num(c.todayOpen)} icon={ListTodo} href="/tasks" hint="Due by end of today" />
        <StatCard label="Points today" value={num(d.rewards.todayPoints)} icon={Sparkles} hint="Incl. pending verification" />
        <StatCard label="Points this month" value={num(d.rewards.monthPoints)} icon={Coins} href="/performance" hint="Earned this month" />
        <StatCard label="Reward balance" value={rupees(d.rewards.cashValuePaise)} icon={Wallet} tone="success" href="/wallet" hint={`${num(d.rewards.wallet.availablePoints)} approved pts`} />
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <Section className="xl:col-span-2" title="Today's priorities" description="Sorted by urgency: overdue first, then priority, due time and patient needs." action={<Button variant="link" size="sm" asChild><Link href="/tasks">All tasks →</Link></Button>}>
          {cards.length ? <div className="grid gap-3">{cards.map((t) => <TaskCard key={t.id} task={t} />)}</div> : <EmptyState title="Nothing due today" description={`Great work, ${firstName}. Upcoming tasks are listed below.`} />}
        </Section>
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>My performance</CardTitle><CardDescription>Last 30 days · fair, rate-based scoring</CardDescription></CardHeader>
            <CardContent className="space-y-3 text-sm">
              {p ? (
                <>
                  <div className="space-y-1"><div className="flex justify-between text-xs"><span>Completion rate</span></div><Meter value={p.completionRate} label="Completion rate" /></div>
                  <div className="space-y-1"><div className="flex justify-between text-xs"><span>On-time rate</span></div><Meter value={p.onTimeRate} label="On-time rate" tone="info" /></div>
                  <div className="space-y-1"><div className="flex justify-between text-xs"><span>Documentation quality</span></div><Meter value={p.docQuality === null ? null : p.docQuality / 100} label="Documentation quality" /></div>
                  <div className="flex items-center justify-between border-t pt-3 text-xs text-muted-foreground"><span>Quality reviews passed</span><span className="tabular">{p.verificationPassRate === null ? "—" : `${Math.round(p.verificationPassRate * 100)}%`}</span></div>
                  <div className="flex items-center justify-between text-xs text-muted-foreground"><span>Verified points</span><span className="tabular font-medium text-foreground">{num(p.verifiedPoints)}</span></div>
                  {p.badges.length > 0 && <div className="flex flex-wrap gap-1.5 pt-1">{p.badges.map((b) => <span key={b} className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-medium text-accent-foreground">🏅 {BADGES[b as keyof typeof BADGES].name}</span>)}</div>}
                </>
              ) : <p className="text-muted-foreground">No tasks yet this month.</p>}
              <Button variant="outline" size="sm" asChild className="w-full"><Link href="/performance">View details</Link></Button>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>My rewards</CardTitle><CardDescription>1 point = {rupees(d.rewards.paisePerPoint, { decimals: true })}</CardDescription></CardHeader>
            <CardContent className="space-y-2 text-sm">
              <div className="flex justify-between"><span className="text-muted-foreground">Available points</span><span className="font-medium tabular">{num(d.rewards.wallet.availablePoints)}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Approved cash value</span><span className="font-medium tabular text-success">{rupees(d.rewards.cashValuePaise)}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Pending verification</span><span className="tabular">{num(d.rewards.wallet.pendingPoints)} pts</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Pending redemptions</span><span className="tabular">{d.rewards.pendingRedemptions.c} · {rupees(d.rewards.pendingRedemptions.paise)}</span></div>
              {d.rewards.payouts.length > 0 && (
                <div className="border-t pt-2 text-xs">
                  <p className="mb-1 font-medium">Recent payouts</p>
                  {d.rewards.payouts.map((x) => <div key={x.p.id} className="flex justify-between text-muted-foreground"><span>{x.code} · {fmtDate(x.p.paidAt)}</span><span className="tabular">{rupees(x.p.amountPaise)}</span></div>)}
                </div>
              )}
              <Button size="sm" asChild className="w-full"><Link href="/wallet">Open wallet</Link></Button>
            </CardContent>
          </Card>
        </div>
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <Section className="xl:col-span-2" title="Upcoming tasks" description={`${c.next7} in the next 7 days · ${c.next30} in the next 30 days`} action={<Button variant="link" size="sm" asChild><Link href="/tasks?scope=upcoming30">Next 30 days →</Link></Button>}>
          {upcoming.length ? <div className="grid gap-2 lg:grid-cols-2">{upcoming.map((t) => <TaskCard key={t.id} task={t} compact />)}</div> : <EmptyState title="No upcoming tasks this week" />}
        </Section>
        <Section title="Upcoming consultations" description="Next 7 days">
          {d.upcomingConsultations.length ? (
            <ul className="divide-y rounded-xl border bg-card">
              {d.upcomingConsultations.map((x) => (
                <li key={x.c.id} className="flex items-center justify-between gap-2 px-4 py-2.5 text-sm">
                  <div className="min-w-0"><Link href={`/tasks/${x.c.taskId}`} className="block truncate font-medium hover:underline">{x.patientName}</Link><span className="text-xs text-muted-foreground">{x.c.consultationType} · {x.c.mode.replace("_", " ")}</span></div>
                  <span className="shrink-0 text-xs text-muted-foreground"><Hourglass className="mr-1 inline size-3" />{fmtDateTime(x.c.scheduledAt)}</span>
                </li>
              ))}
            </ul>
          ) : <EmptyState title="No consultations scheduled" />}
        </Section>
      </div>

      {showPatients && (
        <Section title="My patients" description="Journey stage, next action and last documented contact" action={<Button variant="link" size="sm" asChild><Link href="/patients">All patients →</Link></Button>}>
          {d.myPatients.length ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{d.myPatients.map((p) => <PatientCard key={p.id} p={p} />)}</div> : <EmptyState title="No patients assigned yet" />}
        </Section>
      )}
    </div>
  );
}
