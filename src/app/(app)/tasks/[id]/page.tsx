import Link from "next/link";
import { eq } from "drizzle-orm";
import { ArrowLeft, FileText } from "lucide-react";
import { load } from "@/server/page";
import { getTaskDetail, teamMembersForReassign } from "@/server/services/tasks";
import { listComments } from "@/server/services/collaboration";
import { lookups } from "@/server/services/lookups";
import { asSystem } from "@/server/db";
import { documents, pointTransactions, pointAppeals } from "@/server/db/schema";
import { PageHeader, KeyValue, StatusBadge, Section } from "@/components/common";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { TaskActions, VerifyPanel, AppealForm } from "@/components/tasks/task-actions";
import { CommentThread } from "@/components/comments";
import { fmtDateTime } from "@/lib/time";
import { titleCase } from "@/lib/format";

export default async function TaskPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor, data } = await load(async (tx, actor) => {
    const d = await getTaskDetail(tx, actor, id);
    const comments = await listComments(tx, "task", id);
    const awards = await tx.select().from(pointTransactions).where(eq(pointTransactions.taskId, id));
    const evidence = d.record?.evidenceDocumentIds.length ? await tx.select({ id: documents.id, fileName: documents.fileName }).from(documents).where(eq(documents.taskId, id)) : [];
    const appeals = await asSystem(tx, () => tx.select().from(pointAppeals).where(eq(pointAppeals.taskId, id)));
    const assignees = d.permissions.canReassign ? (await teamMembersForReassign(tx, actor)).filter((u) => (d.task.assigneeRole === "operations" ? u.role === "operations" : ["nutritionist", "team_leader"].includes(u.role))) : [];
    const lk = await lookups(tx);
    return { d, comments, awards, evidence, appeals, assignees, templates: lk.templates };
  });
  const { d } = data;
  const t = d.task;
  const r = d.record;
  const overdue = (t.status === "open" || t.status === "in_progress") && t.dueAt < new Date();
  const optional = Boolean(d.milestone && !d.milestone.required) || actor.role === "team_leader" || actor.role === "super_admin";
  return (
    <>
      <Link href="/tasks" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" />Tasks</Link>
      <PageHeader
        eyebrow={<Link href={`/patients/${d.patient.id}`} className="hover:underline">{d.patient.fullName} · {d.patient.patientCode}</Link>}
        title={t.title}
        description={<span className="flex flex-wrap gap-1.5 pt-1"><StatusBadge status={overdue ? "overdue" : t.status} /><Badge variant="secondary">{d.type.name}</Badge>{t.phase && <Badge variant="outline">Phase {t.phase}</Badge>}<StatusBadge status={t.priority} />{t.attemptNumber > 1 && <Badge variant="muted">Attempt {t.attemptNumber}</Badge>}{t.source === "adhoc" && <Badge variant="muted">Ad-hoc · not point-eligible</Badge>}</span>}
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader><CardTitle>Details</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <KeyValue items={[
                ["Scheduled", fmtDateTime(t.scheduledAt)],
                ["Due by", <span key="d" className={overdue ? "font-medium text-destructive" : ""}>{fmtDateTime(t.dueAt)}</span>],
                ["Original due", fmtDateTime(t.originalDueAt)],
                ["On-time deadline (points)", fmtDateTime(t.onTimeBasisDueAt)],
                ["Assigned to", d.assigneeName ?? "Unassigned"],
                ["Journey milestone", d.milestone ? `Day ${d.milestone.dayOffset} · ${d.milestone.required ? "required" : "optional (when indicated)"}` : "—"],
                ["Patient engagement", <StatusBadge key="e" status={d.patient.engagementStatus} />],
                ["Preferred contact", `${(d.patient.communicationPrefs.channels ?? []).map((c) => c.replace("_", " ")).join(", ")}${d.patient.communicationPrefs.preferredTime ? ` · ${d.patient.communicationPrefs.preferredTime}` : ""}`],
                ["Reschedules", String(t.rescheduleCount)],
              ]} />
              {(t.description || d.type.description) && <p className="text-sm text-muted-foreground">{t.description ?? d.type.description}</p>}
              {t.focus.length > 0 && (
                <div className="rounded-lg bg-muted/50 p-3"><p className="mb-1 text-xs font-medium">Session guide</p><ul className="list-disc space-y-0.5 pl-5 text-sm">{t.focus.map((f) => <li key={f}>{f}</li>)}</ul></div>
              )}
              {d.consultation && <p className="text-sm">Consultation: {d.consultation.consultationType} via {d.consultation.mode.replace("_", " ")} · <StatusBadge status={d.consultation.status} /></p>}
            </CardContent>
          </Card>

          {r && (
            <Card>
              <CardHeader><CardTitle>Follow-up record</CardTitle><CardDescription>Documented by the employee at completion · completeness {r.completenessScore}%</CardDescription></CardHeader>
              <CardContent className="space-y-4 text-sm">
                <KeyValue items={[
                  ["Outcome", titleCase(r.outcome)],
                  ["Contact method", titleCase(r.contactMethod)],
                  ["Contact time", fmtDateTime(r.contactAt)],
                  ["Patient responded", r.patientResponded ? "Yes" : "No"],
                  ["Duration", r.durationMinutes ? `${r.durationMinutes} min` : "—"],
                  ["Next follow-up", fmtDateTime(r.nextFollowUpAt)],
                  ["Recorded", fmtDateTime(r.createdAt)],
                  ["On time", t.onTime === null ? "—" : t.onTime ? "Yes" : "No"],
                ]} />
                <div><p className="text-xs text-muted-foreground">Summary</p><p className="whitespace-pre-wrap">{r.summary}</p></div>
                {r.barriers && <div><p className="text-xs text-muted-foreground">Barriers identified</p><p className="whitespace-pre-wrap">{r.barriers}</p></div>}
                {r.actionsAgreed && <div><p className="text-xs text-muted-foreground">Actions agreed</p><p className="whitespace-pre-wrap">{r.actionsAgreed}</p></div>}
                {data.evidence.length > 0 && <div className="flex flex-wrap gap-2">{data.evidence.map((e) => <a key={e.id} href={`/api/files/${e.id}`} className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-muted"><FileText className="size-3" />{e.fileName}</a>)}</div>}
              </CardContent>
            </Card>
          )}

          <Section title="Task comments" description="Internal discussion about this task">
            <CommentThread entityType="task" entityId={t.id} patientId={d.patient.id} comments={data.comments.map((c) => ({ id: c.c.id, body: c.c.body, kind: c.c.kind, authorName: c.authorName, authorRole: c.authorRole, createdAt: fmtDateTime(c.c.createdAt) }))} />
          </Section>

          <Section title="Activity log" description="Immutable history of this task">
            <ol className="relative space-y-3 border-l pl-5">
              {d.logs.map((l) => (
                <li key={l.id} className="text-sm">
                  <span className="absolute -left-1.5 mt-1.5 size-3 rounded-full border-2 border-card bg-info" aria-hidden />
                  <p><span className="font-medium">{l.actorName}</span> · {l.action.replace(/_/g, " ")}{l.toStatus && l.fromStatus !== l.toStatus ? ` → ${l.toStatus.replace("_", " ")}` : ""}</p>
                  <p className="text-xs text-muted-foreground">{fmtDateTime(l.createdAt)}{l.details && "reason" in l.details && l.details.reason ? ` · ${String(l.details.reason)}` : ""}{l.details && "note" in l.details && l.details.note ? ` · ${String(l.details.note)}` : ""}</p>
                </li>
              ))}
            </ol>
          </Section>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Actions</CardTitle><CardDescription>Closing a task always requires an outcome record</CardDescription></CardHeader>
            <CardContent>
              <TaskActions
                task={{ id: t.id, title: t.title, taskType: t.taskType, typeName: d.type.name, patientId: d.patient.id, patientName: d.patient.fullName, patientCode: d.patient.patientCode, assigneeRole: t.assigneeRole, minSummaryChars: d.type.minSummaryChars, focus: t.focus }}
                status={t.status} scheduledAt={t.scheduledAt.toISOString()} canAct={d.permissions.canAct} canReassign={d.permissions.canReassign} canCancel={d.permissions.canCancel}
                optional={optional} assignees={data.assignees} templates={data.templates}
              />
            </CardContent>
          </Card>
          {t.verificationStatus === "pending" && d.permissions.canVerify && (
            <Card><CardHeader><CardTitle>Evidence review</CardTitle><CardDescription>Points stay pending until you decide{t.qualityFlags.length ? ` · flags: ${t.qualityFlags.map((f) => f.replace(/_/g, " ")).join(", ")}` : ""}</CardDescription></CardHeader><CardContent><VerifyPanel taskId={t.id} /></CardContent></Card>
          )}
          <Card>
            <CardHeader><CardTitle>Points &amp; quality</CardTitle><CardDescription>Verification: <StatusBadge status={t.verificationStatus} /></CardDescription></CardHeader>
            <CardContent className="space-y-2 text-sm">
              {data.awards.length ? data.awards.map((a) => (
                <div key={a.id} className="flex justify-between gap-2"><span className="text-muted-foreground">{a.entryType.replace(/_/g, " ")} · {a.ruleCode?.replace(/_/g, " ") ?? ""}</span><span className="tabular font-medium">{a.entryType === "reject_pending" ? "−" : "+"}{a.points}</span></div>
              )) : <p className="text-muted-foreground">{t.status === "completed" ? "No points for this activity (see activity log for the reason)." : "Points are evaluated when the outcome is recorded."}</p>}
              {t.qualityFlags.length > 0 && <p className="text-xs text-warning-foreground dark:text-warning">Quality checks: {t.qualityFlags.map((f) => f.replace(/_/g, " ")).join(", ")}</p>}
              {t.verificationNote && <p className="text-xs text-muted-foreground">Reviewer: {t.verificationNote}</p>}
              {data.appeals.map((a) => <p key={a.id} className="text-xs">Appeal: <StatusBadge status={a.status} />{a.decisionNote ? ` — ${a.decisionNote}` : ""}</p>)}
              {t.verificationStatus === "rejected" && t.completedBy === actor.id && !data.appeals.some((a) => a.status === "open") && <div className="border-t pt-3"><AppealForm taskId={t.id} /></div>}
            </CardContent>
          </Card>
          {d.retries.length > 0 && (
            <Card><CardHeader><CardTitle>Retry attempts</CardTitle></CardHeader><CardContent className="space-y-1 text-sm">{d.retries.map((x) => <Link key={x.id} href={`/tasks/${x.id}`} className="flex justify-between hover:underline"><span>Attempt {x.attemptNumber}</span><StatusBadge status={x.status} /></Link>)}</CardContent></Card>
          )}
          {t.parentTaskId && <Link href={`/tasks/${t.parentTaskId}`} className="text-sm text-muted-foreground hover:underline">← Previous attempt</Link>}
        </div>
      </div>
    </>
  );
}
