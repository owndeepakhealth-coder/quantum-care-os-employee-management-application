import Link from "next/link";
import { Plus } from "lucide-react";
import { load } from "@/server/page";
import { commandCenter, employeeDashboard, operationsDashboard } from "@/server/services/dashboard";
import { lookups } from "@/server/services/lookups";
import { performance } from "@/server/services/performance";
import { nutritionistWorkloads } from "@/server/services/assignment";
import { verificationQueue } from "@/server/services/tasks";
import { listEscalations } from "@/server/services/escalations";
import { taskTypes } from "@/server/db/schema";
import { toCard } from "@/server/views";
import { PageHeader, DemoBanner, Meter, Section, StatusBadge, EmptyState } from "@/components/common";
import { EmployeeDashboard } from "@/components/dashboard/employee";
import { CommandCenter } from "@/components/dashboard/command-center";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { endOfDay, fmtDate, fmtDateTime, fmtRelative, startOfMonth, zoned } from "@/lib/time";
import { num } from "@/lib/format";
import { ledTeamIds } from "@/server/services/assignment";

export const metadata = { title: "Dashboard" };

function greeting() {
  const h = Number(new Intl.DateTimeFormat("en-IN", { hour: "numeric", hour12: false, timeZone: "Asia/Kolkata" }).format(new Date()));
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

export default async function DashboardPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { actor, data } = await load(async (tx, actor) => {
    if (actor.role === "super_admin") {
      const f = { from: sp.from ? zoned(sp.from) : undefined, to: sp.to ? endOfDay(zoned(sp.to)) : undefined, teamId: sp.teamId || undefined, nutritionistId: sp.nutritionistId || undefined, planId: sp.planId || undefined, phase: sp.phase || undefined, followUp: sp.followUp || undefined };
      return { kind: "admin" as const, cc: await commandCenter(tx, actor, f), lookups: await lookups(tx) };
    }
    const d = await employeeDashboard(tx, actor);
    const min = new Map((await tx.select({ c: taskTypes.code, m: taskTypes.minSummaryChars }).from(taskTypes)).map((r) => [r.c, r.m]));
    const base = { d, cards: d.priorities.map((t) => toCard(t, actor, min)), upcoming: d.upcoming7.slice(0, 10).map((t) => toCard(t, actor, min)) };
    if (actor.role === "team_leader") {
      const led = await ledTeamIds(tx, actor.id);
      const teamId = led[0] ?? null;
      return { kind: "tl" as const, ...base, team: { workloads: teamId ? await nutritionistWorkloads(tx, new Date(), teamId) : [], perf: teamId ? await performance(tx, { from: startOfMonth(), to: endOfDay(), teamId }) : [], queue: await verificationQueue(tx, actor), escalations: (await listEscalations(tx, actor, { status: "open" })).slice(0, 6) } };
    }
    if (actor.role === "operations") return { kind: "ops" as const, ...base, ops: await operationsDashboard(tx, actor) };
    return { kind: "employee" as const, ...base };
  });
  const first = actor.name.replace(/^Dr\.?\s+/, "").split(" ")[0];
  const today = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Kolkata" }).format(new Date());

  if (data.kind === "admin") {
    const query = new URLSearchParams(Object.entries(sp).filter(([, v]) => v) as [string, string][]).toString();
    return (
      <>
        <DemoBanner />
        <PageHeader eyebrow={today} title="Founder command center" description="Every Quantum Membership patient, every follow-up and every reward — in one place." actions={<Button asChild><Link href="/patients/new"><Plus />New patient</Link></Button>} />
        <CommandCenter d={data.cc} lookups={data.lookups} filters={sp} query={query} />
      </>
    );
  }
  return (
    <>
      <DemoBanner />
      <PageHeader eyebrow={today} title={`${greeting()}, ${first}`} description={data.kind === "ops" ? "Registrations, onboarding and scheduling at a glance." : "Here is what needs your attention today."}
        actions={data.kind === "ops" ? <><Button variant="outline" asChild><Link href="/patients/import">Import CSV</Link></Button><Button asChild><Link href="/patients/new"><Plus />New patient</Link></Button></> : undefined} />
      {data.kind === "ops" && (
        <div className="mb-8 grid gap-6 lg:grid-cols-3">
          <Card>
            <CardHeader><CardTitle>Unassigned patients</CardTitle><CardDescription>Assign within the SLA ({data.ops.unassigned.length})</CardDescription></CardHeader>
            <CardContent>{data.ops.unassigned.length ? <ul className="space-y-2 text-sm">{data.ops.unassigned.map((p) => <li key={p.id} className="flex justify-between"><Link href={`/patients/${p.id}`} className="hover:underline">{p.fullName}</Link><span className="text-xs text-muted-foreground">{fmtRelative(p.createdAt)}</span></li>)}</ul> : <p className="text-sm text-muted-foreground">Every patient has a nutritionist.</p>}</CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Onboarding in progress</CardTitle><CardDescription>SLA deadline shown</CardDescription></CardHeader>
            <CardContent><ul className="space-y-2 text-sm">{data.ops.onboardingPending.slice(0, 8).map((p) => <li key={p.id} className="flex justify-between gap-2"><Link href={`/patients/${p.id}`} className="truncate hover:underline">{p.name}</Link><span className={`shrink-0 text-xs ${p.slaDue && p.slaDue < new Date() ? "text-destructive" : "text-muted-foreground"}`}>{fmtDateTime(p.slaDue)}</span></li>)}{!data.ops.onboardingPending.length && <li className="text-muted-foreground">None pending.</li>}</ul></CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Missing documents &amp; consent</CardTitle><CardDescription>{data.ops.duplicateReviews} duplicate review(s) open</CardDescription></CardHeader>
            <CardContent className="space-y-2 text-sm">
              {data.ops.missingConsent.slice(0, 6).map((p) => <div key={p.id} className="flex justify-between"><Link href={`/patients/${p.id}`} className="hover:underline">{p.name}</Link><StatusBadge status="pending" label="Consent pending" /></div>)}
              {!data.ops.missingConsent.length && <p className="text-muted-foreground">All consents recorded.</p>}
              {data.ops.duplicateReviews > 0 && <Button size="sm" variant="outline" asChild className="w-full"><Link href="/patients/duplicates">Review duplicates</Link></Button>}
            </CardContent>
          </Card>
        </div>
      )}
      <EmployeeDashboard d={data.d} cards={data.cards} upcoming={data.upcoming} firstName={first} showPatients={data.kind !== "ops"} />
      {data.kind === "tl" && (
        <div className="mt-8 grid gap-6 xl:grid-cols-3">
          <Section className="xl:col-span-2" title="My team this month" description="Fair, rate-based view (difficulty-weighted, leave excluded)">
            <Card className="py-2"><CardContent className="px-2">
              <Table>
                <TableHeader><TableRow><TableHead>Nutritionist</TableHead><TableHead>Caseload</TableHead><TableHead className="text-right">Overdue</TableHead><TableHead className="w-[18%]">On time</TableHead><TableHead className="w-[18%]">Documentation</TableHead><TableHead className="text-right">Points</TableHead></TableRow></TableHeader>
                <TableBody>
                  {data.team.workloads.map((w) => {
                    const p = data.team.perf.find((x) => x.id === w.id);
                    return (
                      <TableRow key={w.id}>
                        <TableCell className="font-medium"><Link href={`/performance?employee=${w.id}`} className="hover:underline">{w.name}</Link>{w.onLeave && <StatusBadge status="paused" label="On leave" className="ml-2" />}</TableCell>
                        <TableCell className="tabular">{w.activePatients}/{w.maxPatients}</TableCell>
                        <TableCell className={`text-right tabular ${w.overdueTasks ? "text-destructive" : ""}`}>{w.overdueTasks}</TableCell>
                        <TableCell><Meter value={p?.onTimeRate ?? null} tone="info" label="On time" /></TableCell>
                        <TableCell><Meter value={p?.docQuality ? p.docQuality / 100 : null} label="Documentation" /></TableCell>
                        <TableCell className="text-right tabular">{num(p?.verifiedPoints ?? 0)}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent></Card>
          </Section>
          <div className="space-y-6">
            <Section title="Evidence awaiting your review" action={<Button variant="link" size="sm" asChild><Link href="/team?tab=reviews">Review queue →</Link></Button>}>
              {data.team.queue.length ? <ul className="divide-y rounded-xl border bg-card text-sm">{data.team.queue.slice(0, 5).map((q) => <li key={q.t.id} className="px-4 py-2.5"><Link href={`/tasks/${q.t.id}`} className="font-medium hover:underline">{q.t.title}</Link><span className="block text-xs text-muted-foreground">{q.employeeName} · {q.patientCode} · {fmtDate(q.t.completedAt)}</span></li>)}</ul> : <EmptyState title="Review queue is empty" />}
            </Section>
            <Section title="Open escalations" action={<Button variant="link" size="sm" asChild><Link href="/escalations">All →</Link></Button>}>
              {data.team.escalations.length ? <ul className="divide-y rounded-xl border bg-card text-sm">{data.team.escalations.map((e) => <li key={e.e.id} className="flex items-center justify-between gap-2 px-4 py-2.5"><Link href={`/escalations?open=${e.e.id}`} className="truncate hover:underline">{e.patientName ?? "—"}</Link><StatusBadge status={e.e.severity} /></li>)}</ul> : <EmptyState title="No open escalations" />}
            </Section>
          </div>
        </div>
      )}
    </>
  );
}
