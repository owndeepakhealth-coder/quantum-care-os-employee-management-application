"use client";
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { Checkbox } from "@/components/ui/checkbox";
import { escalateTaskAction, rescheduleTaskAction, reassignTaskAction, cancelTaskAction, notApplicableAction } from "@/actions/tasks";
import { useAction } from "@/hooks/use-action";
import { inTz, toLocalInput } from "@/lib/time";

type Props = { taskId: string; title: string; open: boolean; onOpenChange: (o: boolean) => void };

export function RescheduleDialog({ taskId, title, open, onOpenChange, current }: Props & { current: Date | string }) {
  const [at, setAt] = useState(() => {
    const d = new Date(Math.max(new Date(current).getTime(), Date.now()) + 24 * 3600_000);
    return toLocalInput(inTz(d).getDay() === 0 ? new Date(d.getTime() + 24 * 3600_000) : d); // default never on a Sunday
  });
  const [reason, setReason] = useState<"patient_request" | "clinical_reason" | "employee_unavailable" | "other">("patient_request");
  const [note, setNote] = useState("");
  const { run, pending, fieldErrors } = useAction(rescheduleTaskAction, { onSuccess: () => onOpenChange(false) });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={(e) => { e.preventDefault(); run(taskId, { scheduledAt: at, reasonCategory: reason, note }); }} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Reschedule</DialogTitle>
            <DialogDescription>{title}. Reminders move with the task. Only patient- or clinically-driven reschedules move the on-time deadline used for points.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5"><Label htmlFor="rs-at">New date &amp; time</Label><Input id="rs-at" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} required />{fieldErrors.scheduledAt && <p className="text-xs text-destructive">{fieldErrors.scheduledAt}</p>}</div>
          <div className="space-y-1.5">
            <Label htmlFor="rs-reason">Reason</Label>
            <NativeSelect id="rs-reason" value={reason} onChange={(e) => setReason(e.target.value as typeof reason)}>
              <option value="patient_request">Patient requested</option>
              <option value="clinical_reason">Clinical reason</option>
              <option value="employee_unavailable">I am unavailable</option>
              <option value="other">Other</option>
            </NativeSelect>
          </div>
          <div className="space-y-1.5"><Label htmlFor="rs-note">Note</Label><Textarea id="rs-note" value={note} onChange={(e) => setNote(e.target.value)} required rows={2} /></div>
          <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" disabled={pending}>{pending && <Loader2 className="animate-spin" />}Reschedule</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function EscalateDialog({ taskId, title, open, onOpenChange }: Props) {
  const [reason, setReason] = useState("");
  const [severity, setSeverity] = useState<"low" | "medium" | "high" | "critical">("medium");
  const [clinical, setClinical] = useState(false);
  const { run, pending } = useAction(escalateTaskAction, { onSuccess: () => onOpenChange(false) });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={(e) => { e.preventDefault(); run(taskId, { reason, severity, clinical }); }} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Escalate</DialogTitle>
            <DialogDescription>{title}. Escalating closes this task as handled (never counted as missed) and routes it to your team leader — or a clinician for clinical concerns.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5"><Label htmlFor="es-reason">Why does this need escalation?</Label><Textarea id="es-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} required /></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor="es-sev">Severity</Label>
              <NativeSelect id="es-sev" value={severity} onChange={(e) => setSeverity(e.target.value as typeof severity)}>
                <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="critical">Critical</option>
              </NativeSelect>
            </div>
            <label className="flex items-center gap-2 self-end pb-2 text-sm"><Checkbox checked={clinical} onChange={(e) => setClinical(e.target.checked)} /> Clinical concern (route to clinician)</label>
          </div>
          <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" variant="destructive" disabled={pending}>{pending && <Loader2 className="animate-spin" />}Escalate</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ReasonDialog({ taskId, title, open, onOpenChange, kind, assignees }: Props & { kind: "reassign" | "cancel" | "not_applicable"; assignees?: { id: string; name: string; role: string }[] }) {
  const [reason, setReason] = useState("");
  const [assignee, setAssignee] = useState("");
  const reassign = useAction(reassignTaskAction, { onSuccess: () => onOpenChange(false) });
  const cancel = useAction(cancelTaskAction, { onSuccess: () => onOpenChange(false) });
  const na = useAction(notApplicableAction, { onSuccess: () => onOpenChange(false) });
  const pending = reassign.pending || cancel.pending || na.pending;
  const labels = { reassign: ["Reassign task", "Choose a colleague in your permitted team."], cancel: ["Cancel task", "Cancelling requires a documented reason and is recorded in the audit log."], not_applicable: ["Mark not applicable", "Use only when this activity does not apply to the patient's individual care plan (e.g. lab review not clinically indicated)."] } as const;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={(e) => { e.preventDefault(); if (kind === "reassign") reassign.run(taskId, assignee, reason); else if (kind === "cancel") cancel.run(taskId, reason); else na.run(taskId, reason); }} className="grid gap-4">
          <DialogHeader><DialogTitle>{labels[kind][0]}</DialogTitle><DialogDescription>{title}. {labels[kind][1]}</DialogDescription></DialogHeader>
          {kind === "reassign" && (
            <div className="space-y-1.5"><Label htmlFor="ra">New assignee</Label>
              <NativeSelect id="ra" value={assignee} onChange={(e) => setAssignee(e.target.value)} required>
                <option value="">Choose…</option>
                {(assignees ?? []).map((a) => <option key={a.id} value={a.id}>{a.name} · {a.role.replace("_", " ")}</option>)}
              </NativeSelect>
            </div>
          )}
          <div className="space-y-1.5"><Label htmlFor="rs">Reason</Label><Textarea id="rs" value={reason} onChange={(e) => setReason(e.target.value)} required rows={3} /></div>
          <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Close</Button><Button type="submit" variant={kind === "cancel" ? "destructive" : "default"} disabled={pending}>{pending && <Loader2 className="animate-spin" />}Confirm</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
