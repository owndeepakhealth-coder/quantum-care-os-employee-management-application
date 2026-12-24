"use client";
import Link from "next/link";
import { useState } from "react";
import { AlarmClock, ArrowUpRight, CalendarClock, CheckCircle2, Loader2, PhoneOff, Play, Siren, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { fmtDateTime, fmtRelative, fmtTime } from "@/lib/time";
import { useAction } from "@/hooks/use-action";
import { startTaskAction } from "@/actions/tasks";
import { OutcomeDialog, type OutcomeTask } from "./outcome-dialog";
import { EscalateDialog, RescheduleDialog } from "./task-dialogs";

export type TaskCardData = OutcomeTask & {
  status: string;
  priority: string;
  scheduledAt: Date | string;
  dueAt: Date | string;
  phase: number | null;
  overdue: boolean;
  assigneeName?: string | null;
  attemptNumber: number;
  patientNeedsAttention?: boolean;
  verificationStatus?: string;
  canAct: boolean;
  source: string;
};

const PHASES = ["", "Onboarding", "Implementation", "Monitoring", "Evaluation"];
const PRIORITY: Record<string, string> = { urgent: "bg-destructive", high: "bg-warning", normal: "bg-info", low: "bg-muted-foreground/40" };

export function TaskCard({ task, showAssignee = false, compact = false }: { task: TaskCardData; showAssignee?: boolean; compact?: boolean }) {
  const [dialog, setDialog] = useState<null | "complete" | "unreachable" | "reschedule" | "escalate">(null);
  const start = useAction(startTaskAction);
  const open = task.status === "open" || task.status === "in_progress";
  const due = new Date(task.dueAt);
  if (compact) {
    return (
      <Link href={`/tasks/${task.id}`} className="flex items-center gap-3 rounded-lg border bg-card px-3 py-2.5 text-sm transition-colors hover:bg-accent/40">
        <span className={cn("h-8 w-1 shrink-0 rounded-full", PRIORITY[task.priority])} aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{task.title}</p>
          <p className="truncate text-xs text-muted-foreground">{task.patientName} · {task.typeName}{task.phase ? ` · Phase ${task.phase}` : ""}</p>
        </div>
        <span className="shrink-0 text-right text-xs text-muted-foreground tabular">{fmtDateTime(task.scheduledAt)}</span>
      </Link>
    );
  }
  return (
    <article className={cn("group relative flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-xs transition-shadow hover:shadow-md fade-in", task.overdue && "border-destructive/40")} aria-label={`${task.title} for ${task.patientName}`}>
      <span className={cn("absolute top-4 left-0 h-8 w-1 rounded-r-full", PRIORITY[task.priority])} aria-hidden />
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <Link href={`/patients/${task.patientId}`} className="font-medium text-foreground hover:underline">{task.patientName}</Link>
            <span>·</span><span className="tabular">{task.patientCode}</span>
            {task.patientNeedsAttention && <Badge variant="warning">Needs attention</Badge>}
          </div>
          <Link href={`/tasks/${task.id}`} className="block font-medium leading-snug hover:underline">{task.title}</Link>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary">{task.typeName}</Badge>
            {task.phase ? <Badge variant="outline">Phase {task.phase} · {PHASES[task.phase]}</Badge> : null}
            <Badge variant={task.priority === "urgent" ? "destructive" : task.priority === "high" ? "warning" : "muted"} className="capitalize">{task.priority}</Badge>
            {task.attemptNumber > 1 && <Badge variant="muted">Attempt {task.attemptNumber}</Badge>}
            {task.status === "in_progress" && <Badge variant="warning">In progress</Badge>}
            {!open && <Badge variant={task.status === "completed" ? "success" : "muted"} className="capitalize">{task.status.replace("_", " ")}</Badge>}
            {task.verificationStatus === "pending" && <Badge variant="info">Awaiting verification</Badge>}
          </div>
        </div>
        <div className="shrink-0 text-right text-xs">
          <div className={cn("flex items-center justify-end gap-1 font-medium", task.overdue ? "text-destructive" : "text-foreground")}>
            {task.overdue ? <AlarmClock className="size-3.5" /> : <CalendarClock className="size-3.5" />}
            {task.overdue ? `Overdue ${fmtRelative(due).replace(" ago", "")}` : fmtTime(task.scheduledAt)}
          </div>
          <div className="text-muted-foreground">Due {fmtDateTime(due)}</div>
          {showAssignee && <div className="mt-1 flex items-center justify-end gap-1 text-muted-foreground"><User className="size-3" />{task.assigneeName ?? "Unassigned"}</div>}
        </div>
      </div>
      {open && task.canAct && !compact && (
        <div className="flex flex-wrap gap-1.5">
          {task.status === "open" && (
            <Button size="sm" variant="outline" onClick={() => start.run(task.id)} disabled={start.pending}>{start.pending ? <Loader2 className="animate-spin" /> : <Play />}Start</Button>
          )}
          {task.taskType === "membership_review" ? (
            <Button size="sm" variant="success" asChild><Link href={`/tasks/${task.id}`}><CheckCircle2 />Complete</Link></Button>
          ) : (
            <Button size="sm" variant="success" onClick={() => setDialog("complete")}><CheckCircle2 />Complete</Button>
          )}
          <Button size="sm" variant="outline" onClick={() => setDialog("reschedule")}><CalendarClock />Reschedule</Button>
          {task.assigneeRole !== "operations" && <Button size="sm" variant="outline" onClick={() => setDialog("unreachable")}><PhoneOff />Unable to reach</Button>}
          <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setDialog("escalate")}><Siren />Escalate</Button>
          <Button size="sm" variant="ghost" asChild className="ml-auto"><Link href={`/tasks/${task.id}`}>Notes &amp; evidence <ArrowUpRight /></Link></Button>
        </div>
      )}
      {dialog === "complete" || dialog === "unreachable" ? <OutcomeDialog task={task} mode={dialog} open onOpenChange={(o) => !o && setDialog(null)} /> : null}
      {dialog === "reschedule" && <RescheduleDialog taskId={task.id} title={task.title} current={task.scheduledAt} open onOpenChange={(o) => !o && setDialog(null)} />}
      {dialog === "escalate" && <EscalateDialog taskId={task.id} title={task.title} open onOpenChange={(o) => !o && setDialog(null)} />}
    </article>
  );
}
