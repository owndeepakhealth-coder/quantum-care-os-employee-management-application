"use client";
import { useState } from "react";
import { Ban, CalendarClock, CheckCircle2, CircleSlash, Loader2, PhoneOff, Play, Siren, UserRoundCog } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { useAction } from "@/hooks/use-action";
import { fileAppealAction, startTaskAction, verifyTaskAction } from "@/actions/tasks";
import { OutcomeDialog, type OutcomeTask } from "./outcome-dialog";
import { EscalateDialog, ReasonDialog, RescheduleDialog } from "./task-dialogs";

export function TaskActions({ task, status, scheduledAt, canAct, canReassign, canCancel, optional, assignees, templates }: {
  task: OutcomeTask; status: string; scheduledAt: string; canAct: boolean; canReassign: boolean; canCancel: boolean; optional: boolean;
  assignees: { id: string; name: string; role: string }[]; templates: { id: string; name: string }[];
}) {
  const [dialog, setDialog] = useState<null | "complete" | "unreachable" | "reschedule" | "escalate" | "reassign" | "cancel" | "not_applicable">(null);
  const start = useAction(startTaskAction);
  const open = status === "open" || status === "in_progress";
  if (!open) return <p className="text-sm text-muted-foreground">This task is closed. Its outcome record and history are shown on this page.</p>;
  const close = (o: boolean) => !o && setDialog(null);
  return (
    <div className="grid gap-2">
      {canAct && (
        <>
          {status === "open" && <Button variant="outline" onClick={() => start.run(task.id)} disabled={start.pending}>{start.pending ? <Loader2 className="animate-spin" /> : <Play />}Start task</Button>}
          <Button variant="success" onClick={() => setDialog("complete")}><CheckCircle2 />Complete with outcome</Button>
          <Button variant="outline" onClick={() => setDialog("reschedule")}><CalendarClock />Reschedule</Button>
          {task.assigneeRole !== "operations" && <Button variant="outline" onClick={() => setDialog("unreachable")}><PhoneOff />Unable to reach</Button>}
          <Button variant="outline" className="text-destructive" onClick={() => setDialog("escalate")}><Siren />Escalate</Button>
          {optional && <Button variant="ghost" onClick={() => setDialog("not_applicable")}><CircleSlash />Not applicable</Button>}
        </>
      )}
      {canReassign && <Button variant="ghost" onClick={() => setDialog("reassign")}><UserRoundCog />Reassign</Button>}
      {canCancel && <Button variant="ghost" className="text-destructive" onClick={() => setDialog("cancel")}><Ban />Cancel task</Button>}
      {!canAct && !canReassign && !canCancel && <p className="text-sm text-muted-foreground">Only the assigned employee or their team leader can act on this task.</p>}
      {(dialog === "complete" || dialog === "unreachable") && <OutcomeDialog task={task} mode={dialog} open onOpenChange={close} templates={templates} />}
      {dialog === "reschedule" && <RescheduleDialog taskId={task.id} title={task.title} current={scheduledAt} open onOpenChange={close} />}
      {dialog === "escalate" && <EscalateDialog taskId={task.id} title={task.title} open onOpenChange={close} />}
      {(dialog === "reassign" || dialog === "cancel" || dialog === "not_applicable") && <ReasonDialog taskId={task.id} title={task.title} kind={dialog} assignees={assignees} open onOpenChange={close} />}
    </div>
  );
}

export function VerifyPanel({ taskId }: { taskId: string }) {
  const [note, setNote] = useState("");
  const [score, setScore] = useState("4");
  const { run, pending } = useAction(verifyTaskAction);
  return (
    <div className="grid gap-3">
      <div className="space-y-1.5"><Label htmlFor="v-score">Documentation quality (1–5)</Label>
        <NativeSelect id="v-score" value={score} onChange={(e) => setScore(e.target.value)}>{[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n}</option>)}</NativeSelect></div>
      <div className="space-y-1.5"><Label htmlFor="v-note">Review note</Label><Textarea id="v-note" value={note} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="What you checked; for rejections, what is missing" /></div>
      <div className="flex gap-2">
        <Button variant="success" className="flex-1" disabled={pending || note.trim().length < 3} onClick={() => run(taskId, { decision: "approved", note, documentationScore: Number(score) })}>Approve</Button>
        <Button variant="destructive" className="flex-1" disabled={pending || note.trim().length < 10} onClick={() => run(taskId, { decision: "rejected", note, documentationScore: Number(score) })}>Reject</Button>
      </div>
      <p className="text-xs text-muted-foreground">Rejections need a clear explanation (10+ characters). The employee is notified and may appeal.</p>
    </div>
  );
}

export function AppealForm({ taskId }: { taskId: string }) {
  const [reason, setReason] = useState("");
  const { run, pending } = useAction(fileAppealAction, { onSuccess: () => setReason("") });
  return (
    <form onSubmit={(e) => { e.preventDefault(); run(taskId, reason); }} className="grid gap-2">
      <Label htmlFor="appeal">Appeal this decision</Label>
      <Textarea id="appeal" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} placeholder="Explain with evidence (e.g. where the documentation can be found)" />
      <Button type="submit" variant="outline" disabled={pending || reason.trim().length < 20}>{pending && <Loader2 className="animate-spin" />}Submit appeal</Button>
    </form>
  );
}
