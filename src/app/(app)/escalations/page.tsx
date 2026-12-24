import Link from "next/link";
import { load, perms } from "@/server/page";
import { listEscalations, labelFor } from "@/server/services/escalations";
import { listComments } from "@/server/services/collaboration";
import { lookups } from "@/server/services/lookups";
import { PageHeader, StatusBadge, TabLinks, EmptyState, KeyValue } from "@/components/common";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormDialog, ActionButton } from "@/components/form-dialog";
import { CommentThread } from "@/components/comments";
import { ackEscalationAction, escalationActionForm, reassignEscalationForm, resolveEscalationForm } from "@/actions/misc";
import { fmtDateTime, fmtRelative } from "@/lib/time";
import { cn } from "@/lib/utils";

export const metadata = { title: "Escalations" };

export default async function EscalationsPage({ searchParams }: { searchParams: Promise<{ tab?: string; open?: string; mine?: string }> }) {
  const sp = await searchParams;
  const tab = sp.tab ?? "open";
  const { actor, data } = await load(async (tx, actor) => {
    const rows = await listEscalations(tx, actor, { status: tab === "resolved" ? "resolved" : tab === "all" ? "all" : "open", mine: tab === "mine" });
    const selected = sp.open ? rows.find((r) => r.e.id === sp.open) ?? (await listEscalations(tx, actor, { status: "all" })).find((r) => r.e.id === sp.open) : rows[0];
    const comments = selected ? await listComments(tx, "escalation", selected.e.id) : [];
    return { rows, selected, comments, p: await perms(tx, actor, ["escalations.manage"]), staff: (await lookups(tx)).staff };
  });
  const s = data.selected;
  const canManage = s && (actor.role === "super_admin" || s.e.ownerId === actor.id);
  return (
    <>
      <PageHeader title="Escalations" description="Operational and clinical escalations with owner, severity, acknowledgement, actions and resolution. Clinical escalations follow the approved protocol — never an automated diagnosis." />
      <TabLinks active={tab} base="/escalations" tabs={[["open", "Open"], ["mine", "Owned by me"], ["resolved", "Resolved"], ["all", "All"]]} />
      {!data.rows.length && !s ? <EmptyState title="No escalations" description="Escalations are created automatically by SLA rules or by staff." /> : (
        <div className="grid gap-6 lg:grid-cols-5">
          <ul className="space-y-2 lg:col-span-2">
            {data.rows.map((r) => (
              <li key={r.e.id}>
                <Link href={`/escalations?tab=${tab}&open=${r.e.id}`} className={cn("block rounded-xl border bg-card p-3 transition-shadow hover:shadow-md", s?.e.id === r.e.id && "ring-2 ring-ring/50")}>
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-sm font-medium">{labelFor(r.e.type)}</p>
                    <div className="flex shrink-0 gap-1">{r.e.category === "clinical" && <Badge variant="destructive">Clinical</Badge>}<StatusBadge status={r.e.severity} /></div>
                  </div>
                  <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{r.e.reason}</p>
                  <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground"><span>{r.patientName ?? "—"} · owner {r.ownerName ?? "—"}</span><span className="flex items-center gap-1"><StatusBadge status={r.e.status} />{fmtRelative(r.e.createdAt)}</span></div>
                </Link>
              </li>
            ))}
          </ul>
          {s && (
            <div className="space-y-4 lg:col-span-3">
              <Card>
                <CardHeader><CardTitle className="flex flex-wrap items-center gap-2">{labelFor(s.e.type)} <StatusBadge status={s.e.severity} /> <StatusBadge status={s.e.status} /></CardTitle><CardDescription>{s.e.reason}</CardDescription></CardHeader>
                <CardContent className="space-y-4">
                  <KeyValue items={[["Patient", s.e.patientId ? <Link key="p" href={`/patients/${s.e.patientId}`} className="hover:underline">{s.patientName} ({s.patientCode})</Link> : "—"], ["Owner", s.ownerName], ["Category", s.e.category], ["Created", fmtDateTime(s.e.createdAt)], ["Acknowledged", fmtDateTime(s.e.acknowledgedAt)], ["Resolved", fmtDateTime(s.e.resolvedAt)], ["Rule", s.e.ruleCode ?? "Manual"], ["Related task", s.e.taskId ? <Link key="t" href={`/tasks/${s.e.taskId}`} className="hover:underline">Open task</Link> : "—"]]} />
                  {s.e.protocolSteps.length > 0 && (
                    <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3"><p className="mb-1 text-sm font-medium">Approved clinical escalation protocol</p><ol className="list-decimal space-y-1 pl-5 text-sm">{s.e.protocolSteps.map((p) => <li key={p}>{p}</li>)}</ol></div>
                  )}
                  {s.e.actionTaken && <div><p className="text-xs text-muted-foreground">Actions taken</p><pre className="whitespace-pre-wrap font-sans text-sm">{s.e.actionTaken}</pre></div>}
                  {s.e.resolution && <div><p className="text-xs text-muted-foreground">Resolution</p><p className="text-sm">{s.e.resolution}</p></div>}
                  {canManage && s.e.status !== "resolved" && (
                    <div className="flex flex-wrap gap-2 border-t pt-4">
                      {s.e.status === "open" && <ActionButton action={ackEscalationAction.bind(null, s.e.id)} variant="default">Acknowledge</ActionButton>}
                      <FormDialog trigger={<Button size="sm" variant="outline">Record action</Button>} title="Record action taken" action={escalationActionForm.bind(null, s.e.id)} fields={[{ name: "action", label: "Action taken", type: "textarea", required: true }]} />
                      <FormDialog trigger={<Button size="sm" variant="success">Resolve</Button>} title="Resolve escalation" action={resolveEscalationForm.bind(null, s.e.id)} fields={[{ name: "resolution", label: "Resolution", type: "textarea", required: true }]} />
                      {actor.role === "super_admin" && <FormDialog trigger={<Button size="sm" variant="ghost">Reassign</Button>} title="Reassign owner" action={reassignEscalationForm.bind(null, s.e.id)} fields={[{ name: "ownerId", label: "New owner", type: "select", required: true, options: data.staff.filter((x) => x.role !== "nutritionist" && x.role !== "operations" || x.id === s.e.ownerId).map((x) => ({ value: x.id, label: `${x.name} · ${x.role.replace("_", " ")}` })) }]} />}
                    </div>
                  )}
                </CardContent>
              </Card>
              <Card><CardHeader><CardTitle>Escalation conversation</CardTitle></CardHeader><CardContent><CommentThread entityType="escalation" entityId={s.e.id} patientId={s.e.patientId} comments={data.comments.map((c) => ({ id: c.c.id, body: c.c.body, kind: c.c.kind, authorName: c.authorName, authorRole: c.authorRole, createdAt: fmtDateTime(c.c.createdAt) }))} placeholder="Discuss next steps. Mention colleagues with @handle." /></CardContent></Card>
            </div>
          )}
        </div>
      )}
    </>
  );
}
