import Link from "next/link";
import { desc, eq } from "drizzle-orm";
import { load, perms } from "@/server/page";
import { listEmployees, listLeaves, listTeams, tasksDuringLeave } from "@/server/services/team";
import { nutritionistWorkloads, ledTeamIds } from "@/server/services/assignment";
import { verificationQueue } from "@/server/services/tasks";
import { lookups } from "@/server/services/lookups";
import { asSystem } from "@/server/db";
import { pointAppeals, qualityReviews, tasks, users } from "@/server/db/schema";
import { forbidden } from "@/server/errors";
import { PageHeader, StatusBadge, TabLinks, Meter, EmptyState } from "@/components/common";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FormDialog, ActionButton, type Field } from "@/components/form-dialog";
import { appealDecisionForm, createEmployeeForm, decideLeaveAction, leaveForm, nominateForm, recognitionDecisionForm, resetPasswordForm, teamForm, unlockEmployeeAction, updateEmployeeForm } from "@/actions/misc";
import { fmtDate, fmtDateTime, fmtRelative } from "@/lib/time";
import { ROLE_LABELS } from "@/lib/format";
import { Plus } from "lucide-react";

export const metadata = { title: "Team Management" };

const ROLES = Object.entries(ROLE_LABELS).map(([value, label]) => ({ value, label }));
const DAYS = [["1", "Mon"], ["2", "Tue"], ["3", "Wed"], ["4", "Thu"], ["5", "Fri"], ["6", "Sat"], ["0", "Sun"]].map(([value, label]) => ({ value, label }));

export default async function TeamPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const tab = (await searchParams).tab ?? "workload";
  const { actor, data } = await load(async (tx, actor) => {
    if (!["super_admin", "team_leader"].includes(actor.role)) throw forbidden();
    const p = await perms(tx, actor, ["team.manage", "team.approve_leave", "tasks.verify", "rewards.nominate", "rewards.approve_recognition", "appeals.decide"]);
    const led = actor.role === "team_leader" ? await ledTeamIds(tx, actor.id) : null;
    const workloads = await nutritionistWorkloads(tx, new Date(), led ? led[0] ?? "00000000-0000-0000-0000-000000000000" : null);
    const employees = (await listEmployees(tx)).filter((e) => !led || (e.e?.teamId && led.includes(e.e.teamId)) || e.u.id === actor.id);
    const nominations = p["rewards.approve_recognition"] ? await tx.select({ r: qualityReviews, employee: users.fullName }).from(qualityReviews).innerJoin(users, eq(users.id, qualityReviews.employeeId)).where(eq(qualityReviews.reviewType, "quality_recognition")).orderBy(desc(qualityReviews.createdAt)).limit(50) : [];
    const appeals = p["appeals.decide"] ? await asSystem(tx, () => tx.select({ a: pointAppeals, employee: users.fullName, title: tasks.title }).from(pointAppeals).innerJoin(users, eq(users.id, pointAppeals.employeeId)).innerJoin(tasks, eq(tasks.id, pointAppeals.taskId)).orderBy(desc(pointAppeals.createdAt)).limit(50)) : [];
    return { p, workloads, employees, teams: await listTeams(tx), leaves: await listLeaves(tx, actor), leaveTasks: await tasksDuringLeave(tx, actor), queue: p["tasks.verify"] ? await verificationQueue(tx, actor) : [], nominations, appeals, lk: await lookups(tx) };
  });
  const p = data.p;
  const tabs: [string, string, number?][] = [["workload", "Workload"], ["employees", "Employees"], ["reviews", "Evidence reviews", data.queue.length], ["leave", "Leave & coverage", data.leaves.filter((l) => l.l.status === "requested").length]];
  if (p["rewards.approve_recognition"] || p["rewards.nominate"]) tabs.push(["recognition", "Recognition", data.nominations.filter((n) => n.r.decision === "nominated").length]);
  if (p["appeals.decide"]) tabs.push(["appeals", "Appeals", data.appeals.filter((a) => a.a.status === "open").length]);
  if (p["team.manage"]) tabs.push(["teams", "Teams"]);
  const teamOpts = data.teams.map((t) => ({ value: t.t.id, label: t.t.name }));
  const employeeFields = (e?: (typeof data.employees)[number]): Field[] => [
    { name: "role", label: "Role", type: "select", required: true, options: ROLES, defaultValue: e?.u.role ?? "nutritionist" },
    { name: "teamId", label: "Team", type: "select", options: teamOpts, defaultValue: e?.e?.teamId ?? "" },
    { name: "designation", label: "Designation", defaultValue: e?.e?.designation ?? "" },
    { name: "maxPatients", label: "Max active patients", type: "number", defaultValue: String(e?.e?.maxPatients ?? 40) },
    { name: "isClinician", label: "Clinician (receives clinical escalations)", type: "checkbox", defaultValue: e?.e?.isClinician ?? false },
    { name: "isOperationsLead", label: "Operations lead (receives assignment escalations)", type: "checkbox", defaultValue: e?.e?.isOperationsLead ?? false },
    { name: "acceptsNewPatients", label: "Accepts new patients (workload allocation)", type: "checkbox", defaultValue: e?.e?.acceptsNewPatients ?? true },
    { name: "isActive", label: "Account active", type: "checkbox", defaultValue: e?.u.isActive ?? true },
    { name: "workingDays", label: "Working days (override)", type: "multicheck", wide: true, options: DAYS, defaultValue: (e?.e?.workingHours?.days ?? []).map(String) },
    { name: "workStart", label: "Work start", type: "text", placeholder: "09:00", defaultValue: e?.e?.workingHours?.start ?? "" },
    { name: "workEnd", label: "Work end", type: "text", placeholder: "18:00", defaultValue: e?.e?.workingHours?.end ?? "" },
  ];
  return (
    <>
      <PageHeader title="Team management" description={actor.role === "team_leader" ? "Your team's workload, evidence reviews, leave and coverage." : "Employees, teams, workload, reviews, leave and appeals."}
        actions={<>
          {p["rewards.nominate"] && <FormDialog trigger={<Button variant="outline">Nominate recognition</Button>} title="Nominate quality recognition" description={actor.role === "super_admin" ? "Approved immediately and points awarded." : "Sent to the Super Admin for approval."} action={nominateForm} fields={[{ name: "employeeId", label: "Employee", type: "select", required: true, options: data.employees.filter((e) => e.u.id !== actor.id && e.u.role !== "super_admin").map((e) => ({ value: e.u.id, label: e.u.fullName })) }, { name: "note", label: "What quality of care is being recognised?", type: "textarea", required: true }]} />}
          {p["team.manage"] && <FormDialog wide trigger={<Button><Plus />New employee</Button>} title="Create employee account" description="The employee must change the temporary password at first sign-in." action={createEmployeeForm} fields={[
            { name: "fullName", label: "Full name", required: true }, { name: "email", label: "Work email", type: "email", required: true }, { name: "employeeCode", label: "Employee code", required: true }, { name: "phone", label: "Phone", type: "tel" },
            ...employeeFields().filter((f) => !["isActive", "acceptsNewPatients", "workingDays", "workStart", "workEnd"].includes(f.name)),
            { name: "temporaryPassword", label: "Temporary password", type: "password", required: true, hint: "10+ characters with letters and numbers" },
          ]} />}
        </>} />
      <TabLinks active={tab} base="/team" tabs={tabs} />

      {tab === "workload" && (
        <Card className="py-0">
          <Table>
            <TableHeader><TableRow><TableHead>Nutritionist</TableHead><TableHead>Team</TableHead><TableHead className="w-[28%]">Caseload vs capacity</TableHead><TableHead className="text-right">Open tasks</TableHead><TableHead className="text-right">Overdue</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
            <TableBody>{data.workloads.map((w) => (
              <TableRow key={w.id}><TableCell className="font-medium"><Link href={`/performance?employee=${w.id}`} className="hover:underline">{w.name}</Link></TableCell><TableCell className="text-muted-foreground">{w.teamName}</TableCell><TableCell><div className="flex items-center gap-2"><span className="w-14 text-xs tabular">{w.activePatients}/{w.maxPatients}</span><Meter value={w.utilisation} tone={w.utilisation > 0.9 ? "destructive" : "success"} /></div></TableCell><TableCell className="text-right tabular">{w.openTasks}</TableCell><TableCell className={`text-right tabular ${w.overdueTasks ? "text-destructive" : ""}`}>{w.overdueTasks}</TableCell><TableCell>{w.onLeave ? <Badge variant="warning">On leave today</Badge> : w.acceptsNewPatients ? <Badge variant="success">Accepting</Badge> : <Badge variant="muted">Not accepting</Badge>}</TableCell></TableRow>
            ))}</TableBody>
          </Table>
        </Card>
      )}

      {tab === "employees" && (
        <Card className="py-0">
          <Table>
            <TableHeader><TableRow><TableHead>Employee</TableHead><TableHead>Role</TableHead><TableHead>Team</TableHead><TableHead>Handle</TableHead><TableHead>Last sign-in</TableHead><TableHead>Status</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>{data.employees.map((e) => (
              <TableRow key={e.u.id}>
                <TableCell><span className="font-medium">{e.u.fullName}</span><span className="block text-xs text-muted-foreground">{e.u.email} · {e.e?.employeeCode}</span></TableCell>
                <TableCell>{ROLE_LABELS[e.u.role]}{e.e?.isClinician && <Badge variant="info" className="ml-1">Clinician</Badge>}{e.e?.isOperationsLead && <Badge variant="info" className="ml-1">Ops lead</Badge>}</TableCell>
                <TableCell>{e.teamName ?? "—"}</TableCell><TableCell className="font-mono text-xs">@{e.u.handle}</TableCell>
                <TableCell className="text-xs text-muted-foreground">{fmtRelative(e.u.lastLoginAt)}</TableCell>
                <TableCell><StatusBadge status={e.u.isActive ? "active" : "cancelled"} label={e.u.isActive ? "Active" : "Deactivated"} />{e.u.isLocked && <Badge variant="warning" className="ml-1" title={`Locked after repeated wrong passwords until ${fmtDateTime(e.u.lockedUntil)}`}>Locked</Badge>}</TableCell>
                <TableCell className="text-right">{p["team.manage"] && <div className="flex justify-end gap-1">
                  {e.u.isLocked && <ActionButton action={unlockEmployeeAction.bind(null, e.u.id)} variant="outline">Unlock</ActionButton>}
                  <FormDialog wide trigger={<Button size="sm" variant="ghost">Edit</Button>} title={`Edit ${e.u.fullName}`} action={updateEmployeeForm.bind(null, e.u.id)} fields={employeeFields(e)} />
                  {e.u.id !== actor.id && <FormDialog trigger={<Button size="sm" variant="ghost">Reset password</Button>} title="Issue temporary password" description="All sessions are revoked; the employee must change it at next sign-in." action={resetPasswordForm.bind(null, e.u.id)} fields={[{ name: "temporaryPassword", label: "Temporary password", type: "password", required: true }]} />}
                </div>}</TableCell>
              </TableRow>
            ))}</TableBody>
          </Table>
        </Card>
      )}

      {tab === "reviews" && (data.queue.length ? (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">Tasks whose points require evidence approval (rule-based) or were flagged by quality checks. You cannot review your own work.</p>
          {data.queue.map((q) => (
            <Card key={q.t.id} className="gap-2 px-4 py-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div><Link href={`/tasks/${q.t.id}`} className="font-medium hover:underline">{q.t.title}</Link><p className="text-xs text-muted-foreground">{q.employeeName} · {q.patientName} ({q.patientCode}) · completed {fmtDateTime(q.t.completedAt)} · {q.t.onTime ? "on time" : "late"}</p></div>
                <div className="flex flex-wrap gap-1">{q.t.qualityFlags.map((f) => <Badge key={f} variant="warning">{f.replace(/_/g, " ")}</Badge>)}<Badge variant="secondary">{q.typeName}</Badge></div>
              </div>
              {q.record && <p className="line-clamp-3 text-sm">{q.record.summary}</p>}
              <Button size="sm" variant="outline" asChild className="w-fit"><Link href={`/tasks/${q.t.id}`}>Review evidence</Link></Button>
            </Card>
          ))}
        </div>
      ) : <EmptyState title="No evidence awaiting review" />)}

      {tab === "leave" && (
        <div className="grid gap-6 xl:grid-cols-3">
          <Card className="xl:col-span-2 py-0">
            <Table>
              <TableHeader><TableRow><TableHead>Employee</TableHead><TableHead>Dates</TableHead><TableHead>Type</TableHead><TableHead>Status</TableHead><TableHead /></TableRow></TableHeader>
              <TableBody>{data.leaves.map((l) => (
                <TableRow key={l.l.id}><TableCell className="font-medium">{l.name}</TableCell><TableCell className="text-sm">{fmtDate(l.l.startDate)} → {fmtDate(l.l.endDate)}{l.l.reason && <span className="block text-xs text-muted-foreground">{l.l.reason}</span>}</TableCell><TableCell className="capitalize">{l.l.leaveType}</TableCell><TableCell><StatusBadge status={l.l.status === "requested" ? "pending" : l.l.status} /></TableCell>
                  <TableCell className="text-right">{l.l.status === "requested" && p["team.approve_leave"] && l.l.employeeId !== actor.id && <div className="flex justify-end gap-1"><ActionButton action={decideLeaveAction.bind(null, l.l.id, "approved")} variant="success">Approve</ActionButton><ActionButton action={decideLeaveAction.bind(null, l.l.id, "rejected")} variant="ghost">Reject</ActionButton></div>}</TableCell></TableRow>
              ))}{!data.leaves.length && <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No leave records.</TableCell></TableRow>}</TableBody>
            </Table>
          </Card>
          <div className="space-y-6">
            {p["team.approve_leave"] && <Card><CardHeader><CardTitle>Record approved leave</CardTitle><CardDescription>Excluded from performance denominators</CardDescription></CardHeader><CardContent><FormDialog trigger={<Button variant="outline">Record leave</Button>} title="Record leave for an employee" action={leaveForm} fields={[{ name: "employeeId", label: "Employee", type: "select", required: true, options: data.employees.filter((e) => e.u.id !== actor.id).map((e) => ({ value: e.u.id, label: e.u.fullName })) }, { name: "leaveType", label: "Type", type: "select", required: true, options: ["casual", "sick", "earned", "other"].map((x) => ({ value: x, label: x })) }, { name: "startDate", label: "From", type: "date", required: true }, { name: "endDate", label: "To", type: "date", required: true }, { name: "reason", label: "Reason", type: "textarea" }]} /></CardContent></Card>}
            <Card>
              <CardHeader><CardTitle>Tasks during approved leave</CardTitle><CardDescription>Reassign these so no patient is missed</CardDescription></CardHeader>
              <CardContent className="space-y-2 text-sm">{data.leaveTasks.map((t) => <Link key={t.task_id} href={`/tasks/${t.task_id}`} className="block rounded-md border p-2 hover:bg-muted/40"><p className="font-medium">{t.title}</p><p className="text-xs text-muted-foreground">{t.employee} · {t.patient_code} · due {fmtDateTime(t.due_at)}</p></Link>)}{!data.leaveTasks.length && <p className="text-muted-foreground">No tasks fall on approved leave.</p>}</CardContent>
            </Card>
          </div>
        </div>
      )}

      {tab === "recognition" && (
        <Card className="py-0">
          <Table>
            <TableHeader><TableRow><TableHead>Employee</TableHead><TableHead>Note</TableHead><TableHead>Date</TableHead><TableHead>Status</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>{data.nominations.map((n) => (
              <TableRow key={n.r.id}><TableCell className="font-medium">{n.employee}</TableCell><TableCell className="max-w-md text-sm">{n.r.note}</TableCell><TableCell className="text-xs">{fmtDate(n.r.createdAt)}</TableCell><TableCell><StatusBadge status={n.r.decision} /></TableCell>
                <TableCell className="text-right">{n.r.decision === "nominated" && p["rewards.approve_recognition"] && n.r.employeeId !== actor.id && <FormDialog trigger={<Button size="sm">Decide</Button>} title={`Recognition for ${n.employee}`} action={recognitionDecisionForm.bind(null, n.r.id)} fields={[{ name: "decision", label: "Decision", type: "select", required: true, options: [{ value: "approved", label: "Approve (+points)" }, { value: "rejected", label: "Decline" }] }, { name: "note", label: "Note", type: "textarea" }]} />}</TableCell></TableRow>
            ))}{!data.nominations.length && <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No nominations yet.</TableCell></TableRow>}</TableBody>
          </Table>
        </Card>
      )}

      {tab === "appeals" && (
        <Card className="py-0">
          <Table>
            <TableHeader><TableRow><TableHead>Employee</TableHead><TableHead>Task</TableHead><TableHead>Appeal</TableHead><TableHead>Status</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>{data.appeals.map((a) => (
              <TableRow key={a.a.id}><TableCell className="font-medium">{a.employee}</TableCell><TableCell><Link href={`/tasks/${a.a.taskId}`} className="hover:underline">{a.title}</Link></TableCell><TableCell className="max-w-md text-sm">{a.a.reason}{a.a.decisionNote && <span className="block text-xs text-muted-foreground">Decision: {a.a.decisionNote}</span>}</TableCell><TableCell><StatusBadge status={a.a.status} /></TableCell>
                <TableCell className="text-right">{a.a.status === "open" && a.a.employeeId !== actor.id && <FormDialog trigger={<Button size="sm">Decide</Button>} title="Decide appeal" description="Upheld appeals post an appeal_award ledger entry." action={appealDecisionForm.bind(null, a.a.id)} fields={[{ name: "decision", label: "Decision", type: "select", required: true, options: [{ value: "upheld", label: "Uphold" }, { value: "denied", label: "Deny" }] }, { name: "points", label: "Points to restore (if upheld)", type: "number", defaultValue: "25", showIf: { field: "decision", equals: "upheld" } }, { name: "note", label: "Explanation", type: "textarea", required: true }]} />}</TableCell></TableRow>
            ))}{!data.appeals.length && <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No appeals.</TableCell></TableRow>}</TableBody>
          </Table>
        </Card>
      )}

      {tab === "teams" && p["team.manage"] && (
        <div className="space-y-3">
          <FormDialog trigger={<Button variant="outline"><Plus />New team</Button>} title="Create team" action={teamForm.bind(null, null)} fields={[{ name: "name", label: "Name", required: true }, { name: "leaderId", label: "Team leader", type: "select", options: data.lk.staff.filter((s) => s.role === "team_leader").map((s) => ({ value: s.id, label: s.name })) }, { name: "description", label: "Description", type: "textarea" }]} />
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{data.teams.map((t) => (
            <Card key={t.t.id}><CardHeader><CardTitle>{t.t.name}</CardTitle><CardDescription>{t.t.description}</CardDescription></CardHeader><CardContent className="flex items-center justify-between text-sm"><span>Leader: {t.leaderName ?? "—"} · {t.members} members</span>
              <FormDialog trigger={<Button size="sm" variant="ghost">Edit</Button>} title={`Edit ${t.t.name}`} action={teamForm.bind(null, t.t.id)} fields={[{ name: "name", label: "Name", required: true, defaultValue: t.t.name }, { name: "leaderId", label: "Team leader", type: "select", defaultValue: t.t.leaderId ?? "", options: data.lk.staff.filter((s) => s.role === "team_leader").map((s) => ({ value: s.id, label: s.name })) }, { name: "description", label: "Description", type: "textarea", defaultValue: t.t.description ?? "" }]} />
            </CardContent></Card>
          ))}</div>
        </div>
      )}
    </>
  );
}
