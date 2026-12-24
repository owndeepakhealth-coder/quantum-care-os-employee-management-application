"use client";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Loader2, PhoneOff, CheckCircle2, AlertTriangle } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { Checkbox } from "@/components/ui/checkbox";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { completeTaskAction, type OutcomeForm } from "@/actions/tasks";
import { useAction } from "@/hooks/use-action";
import { toLocalInput } from "@/lib/time";

export type OutcomeTask = { id: string; title: string; taskType: string; typeName: string; patientId: string; patientName: string; patientCode: string; assigneeRole: string; minSummaryChars?: number; focus?: string[] };

function FieldError({ msg }: { msg?: string }) {
  return msg ? <p className="text-xs text-destructive">{msg}</p> : null;
}

export function OutcomeDialog({ task, mode, open, onOpenChange, templates }: { task: OutcomeTask; mode: "complete" | "unreachable"; open: boolean; onOpenChange: (o: boolean) => void; templates?: { id: string; name: string }[] }) {
  const isAdmin = task.assigneeRole === "operations" || task.taskType === "admin_issue" || task.taskType === "admin_onboarding";
  // Outreach reviews are internal team-leader work: no patient contact is needed to document them.
  const internalAllowed = isAdmin || task.taskType === "outreach_review";
  const [outcome, setOutcome] = useState<OutcomeForm["outcome"]>(mode === "complete" ? "completed" : "contact_unsuccessful");
  const [contactMethod, setContactMethod] = useState<OutcomeForm["contactMethod"]>(internalAllowed ? "internal" : "phone_call");
  const [contactAt, setContactAt] = useState(() => toLocalInput(new Date()));
  const [summary, setSummary] = useState("");
  const [barriers, setBarriers] = useState("");
  const [actionsAgreed, setActionsAgreed] = useState("");
  const [nextFollowUpAt, setNext] = useState("");
  const [extra, setExtra] = useState(false);
  const [duration, setDuration] = useState<string>("");
  const [concern, setConcern] = useState(false);
  const [concernDetails, setConcernDetails] = useState("");
  const [severity, setSeverity] = useState<"high" | "critical">("high");
  const [pendingAction, setPendingAction] = useState<"" | "follow_up" | "not_available">("");
  const [nextStep, setNextStep] = useState<"none" | "repeat" | "transition" | "end">("none");
  const [templateId, setTemplateId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const min = outcome === "completed" ? (task.minSummaryChars ?? 30) : 10;

  const { run, pending, fieldErrors, error } = useAction(completeTaskAction, {
    onSuccess: (d) => {
      const pts = d.awards.filter((a) => a.status === "confirmed" || a.status === "pending");
      const total = pts.reduce((s, a) => s + a.points, 0);
      if (d.status === "completed") {
        toast.success(`Completed${d.onTime ? " on time" : " (after due time)"}`, {
          description: total ? `+${total} points${pts.some((p) => p.status === "pending") ? " — pending verification" : ""}` : d.awards[0]?.reason,
        });
        if (d.markedNotAvailable.length) toast.info("Marked as not available", { description: `${d.markedNotAvailable.join(", ")} — no further tasks will be created for these.` });
        if (d.followUpTaskId) toast.info("One follow-up scheduled", { description: "A single task to collect the remaining details is in the operations queue." });
      } else {
        toast.success("Outcome recorded", {
          description: d.reviewAlreadyOpen
            ? "An outreach review is already open for this patient with your team leader — no new review was created."
            : d.escalationId
              ? "Repeated non-response — your team leader has been asked for an outreach review."
              : "A retry follow-up has been scheduled. No penalty for patient non-response.",
        });
      }
      if (d.flags.length) toast.info("Sent for team leader review", { description: `Quality checks: ${d.flags.map((f: string) => f.replace(/_/g, " ")).join(", ")}` });
      onOpenChange(false);
    },
  });

  const responded = useMemo(() => outcome === "completed" || outcome === "patient_declined" || outcome === "rescheduled_by_patient", [outcome]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    let evidence: string[] = [];
    if (file) {
      setUploading(true);
      const fd = new FormData();
      fd.set("file", file);
      fd.set("patientId", task.patientId);
      fd.set("taskId", task.id);
      fd.set("category", isAdmin ? "other" : "consultation_note");
      const r = await fetch("/api/files", { method: "POST", body: fd });
      setUploading(false);
      const j = await r.json();
      if (!r.ok) { toast.error(j.error ?? "Upload failed"); return; }
      evidence = [j.id];
    }
    await run(task.id, {
      outcome, contactMethod, contactAt, patientResponded: (isAdmin || contactMethod === "internal") && outcome === "completed" ? false : responded,
      summary, barriers, actionsAgreed, nextFollowUpAt: nextFollowUpAt || null, scheduleExtraFollowUp: extra,
      durationMinutes: duration ? Number(duration) : null, evidenceDocumentIds: evidence,
      concerningSymptom: concern, concerningSymptomDetails: concernDetails, concernSeverity: severity,
      pendingItemsAction: pendingAction || undefined, journeyNextStep: nextStep, transitionTemplateId: templateId || undefined,
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {mode === "complete" ? <CheckCircle2 className="size-5 text-success" /> : <PhoneOff className="size-5 text-muted-foreground" />}
              {mode === "complete" ? "Record outcome" : "Unable to reach patient"}
            </DialogTitle>
            <DialogDescription>
              {task.title} · {task.patientName} ({task.patientCode}). A task is only closed with a documented outcome.
            </DialogDescription>
          </DialogHeader>

          {task.focus && task.focus.length > 0 && mode === "complete" && (
            <div className="rounded-lg bg-muted/60 p-3 text-xs">
              <p className="mb-1 font-medium">Cover in this session</p>
              <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">{task.focus.map((f) => <li key={f}>{f}</li>)}</ul>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="outcome">Outcome</Label>
              <NativeSelect id="outcome" value={outcome} onChange={(e) => setOutcome(e.target.value as OutcomeForm["outcome"])}>
                {mode === "complete" ? (
                  <>
                    <option value="completed">Completed</option>
                    {!isAdmin && <option value="patient_declined">Patient declined</option>}
                    {!isAdmin && <option value="rescheduled_by_patient">Patient asked to reschedule</option>}
                  </>
                ) : (
                  <>
                    <option value="contact_unsuccessful">Contact unsuccessful (no answer)</option>
                    <option value="patient_unavailable">Patient unavailable</option>
                  </>
                )}
              </NativeSelect>
              <FieldError msg={fieldErrors.outcome || fieldErrors.patientResponded} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="method">Contact method</Label>
              <NativeSelect id="method" value={contactMethod} onChange={(e) => setContactMethod(e.target.value as OutcomeForm["contactMethod"])}>
                <option value="phone_call">Phone call</option>
                <option value="whatsapp">WhatsApp</option>
                <option value="video_call">Video call</option>
                <option value="in_person">In person</option>
                <option value="email">Email</option>
                <option value="sms">SMS</option>
                {internalAllowed && <option value="internal">Internal / no patient contact</option>}
              </NativeSelect>
              <FieldError msg={fieldErrors.contactMethod} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="contactAt">Date &amp; time</Label>
              <Input id="contactAt" type="datetime-local" value={contactAt} onChange={(e) => setContactAt(e.target.value)} required />
              <FieldError msg={fieldErrors.contactAt} />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="summary">{mode === "complete" ? "Summary of discussion" : "What was attempted"}</Label>
              <span className={`text-xs tabular ${summary.trim().length >= min ? "text-success" : "text-muted-foreground"}`}>{summary.trim().length}/{min}+</span>
            </div>
            <Textarea id="summary" value={summary} onChange={(e) => setSummary(e.target.value)} rows={4} required placeholder={mode === "complete" ? "What was reviewed, what the patient shared, what was explained…" : "e.g. Called twice at 10:30 and 11:00, no answer; WhatsApp message sent."} aria-invalid={Boolean(fieldErrors.summary)} />
            <FieldError msg={fieldErrors.summary} />
          </div>

          {mode === "complete" && !isAdmin && outcome === "completed" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="barriers">Barriers identified</Label>
                <Textarea id="barriers" value={barriers} onChange={(e) => setBarriers(e.target.value)} rows={2} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="actions">Actions agreed</Label>
                <Textarea id="actions" value={actionsAgreed} onChange={(e) => setActionsAgreed(e.target.value)} rows={2} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="duration">Session duration (minutes)</Label>
                <Input id="duration" type="number" min={0} max={600} value={duration} onChange={(e) => setDuration(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="next">Next follow-up agreed</Label>
                <Input id="next" type="datetime-local" value={nextFollowUpAt} onChange={(e) => setNext(e.target.value)} />
                <FieldError msg={fieldErrors.nextFollowUpAt} />
                <label className="flex items-center gap-2 text-xs text-muted-foreground"><Checkbox checked={extra} onChange={(e) => setExtra(e.target.checked)} disabled={!nextFollowUpAt} /> Create an extra follow-up task at this time (not point-eligible)</label>
              </div>
            </div>
          )}
          {mode === "unreachable" && (
            <div className="space-y-1.5 sm:w-1/2">
              <Label htmlFor="retry">Retry at (optional)</Label>
              <Input id="retry" type="datetime-local" value={nextFollowUpAt} onChange={(e) => setNext(e.target.value)} />
              <FieldError msg={fieldErrors.nextFollowUpAt} />
              <p className="text-xs text-muted-foreground">Leave empty to retry next working day at the same time. Sundays are not working days.</p>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="evidence">Evidence / consultation note (optional · PDF, JPG, PNG · max 10 MB)</Label>
            <Input id="evidence" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </div>

          {isAdmin && mode === "complete" && (
            <fieldset className="space-y-2 rounded-lg border p-3 text-sm">
              <legend className="px-1 font-medium">Onboarding details</legend>
              {([
                ["", "All details are now in the patient record", "Nothing is pending."],
                ["follow_up", "Some details are still missing — schedule one follow-up", "Only one follow-up task is kept open per patient (at most 3 rounds in total)."],
                ["not_available", "The patient doesn't have or won't share them — mark as not available", "Stops further tasks for email, age or emergency contact. Consent can never be waived."],
              ] as const).map(([value, label, hint]) => (
                <label key={value || "none"} className="flex items-start gap-2">
                  <input type="radio" name="pendingAction" value={value} checked={pendingAction === value} onChange={() => setPendingAction(value)} className="mt-1 accent-primary" />
                  <span>{label}<span className="block text-xs text-muted-foreground">{hint}</span></span>
                </label>
              ))}
              <FieldError msg={fieldErrors.pendingItemsAction} />
            </fieldset>
          )}

          {!isAdmin && (
            <div className="rounded-lg border border-warning/40 p-3">
              <label className="flex items-center gap-2 text-sm font-medium"><Checkbox checked={concern} onChange={(e) => setConcern(e.target.checked)} /> <AlertTriangle className="size-4 text-warning" /> Patient reported a concerning symptom</label>
              {concern && (
                <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_160px]">
                  <Textarea value={concernDetails} onChange={(e) => setConcernDetails(e.target.value)} placeholder="Patient's own words, when it started…" rows={2} aria-label="Symptom details" />
                  <NativeSelect value={severity} onChange={(e) => setSeverity(e.target.value as "high" | "critical")} aria-label="Severity">
                    <option value="high">High</option>
                    <option value="critical">Critical</option>
                  </NativeSelect>
                  <p className="text-xs text-muted-foreground sm:col-span-2">This creates a clinical escalation for a qualified clinician following the approved protocol. Do not advise on diagnosis or medication.</p>
                  <FieldError msg={fieldErrors.concerningSymptomDetails} />
                </div>
              )}
            </div>
          )}

          {task.taskType === "membership_review" && mode === "complete" && outcome === "completed" && (
            <div className="grid gap-2 rounded-lg border p-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="nextStep">Care plan next step</Label>
                <NativeSelect id="nextStep" value={nextStep} onChange={(e) => setNextStep(e.target.value as typeof nextStep)}>
                  <option value="none">Decide later (auto-continue if membership active)</option>
                  <option value="repeat">Repeat this roadmap</option>
                  <option value="transition">Transition to another care plan</option>
                  <option value="end">Close this journey (no new cycle)</option>
                </NativeSelect>
              </div>
              {nextStep === "transition" && (
                <div className="space-y-1.5">
                  <Label htmlFor="tpl">New care plan</Label>
                  <NativeSelect id="tpl" value={templateId} onChange={(e) => setTemplateId(e.target.value)} required>
                    <option value="">Choose…</option>
                    {(templates ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </NativeSelect>
                </div>
              )}
            </div>
          )}

          {error && !Object.keys(fieldErrors).length && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant={mode === "complete" ? "success" : "default"} disabled={pending || uploading}>
              {(pending || uploading) && <Loader2 className="animate-spin" />} {mode === "complete" ? "Save outcome" : "Record attempt"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
