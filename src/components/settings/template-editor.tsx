"use client";
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useAction } from "@/hooks/use-action";
import { templateVersionAction } from "@/actions/settings";

/**
 * Edits a journey template by creating a NEW version. The JSON contains phases and
 * milestones (key, title, taskType, day, phase, role, required, priority, time,
 * dueWindowHours, repeat {everyDays, untilDay}, focus[], onboarding, weight).
 */
export function TemplateEditor({ templateId, templateName, initial }: { templateId: string; templateName: string; initial: string }) {
  const [open, setOpen] = useState(false);
  const [json, setJson] = useState(initial);
  const [note, setNote] = useState("");
  const [publish, setPublish] = useState(true);
  const { run, pending, error } = useAction(templateVersionAction, { onSuccess: () => setOpen(false) });
  let parseError: string | null = null;
  try { JSON.parse(json); } catch (e) { parseError = (e as Error).message; }
  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (o) setJson(initial); }}>
      <DialogTrigger asChild><Button size="sm">Edit → new version</Button></DialogTrigger>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader><DialogTitle>New version of “{templateName}”</DialogTitle><DialogDescription>Saving creates a new version. Patients already on an older version keep it; new journeys use the latest published version. All clinical activities remain subject to each patient&apos;s individual care plan.</DialogDescription></DialogHeader>
        <Textarea value={json} onChange={(e) => setJson(e.target.value)} rows={22} className="font-mono text-xs" spellCheck={false} aria-label="Template definition JSON" />
        {parseError && <p className="text-xs text-destructive">JSON error: {parseError}</p>}
        {error && <p className="text-xs text-destructive">{error}</p>}
        <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
          <div className="space-y-1.5"><Label htmlFor="cn">Change note</Label><Input id="cn" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Added Day 21 sleep review" /></div>
          <label className="flex items-center gap-2 self-end pb-2 text-sm"><Checkbox checked={publish} onChange={(e) => setPublish(e.target.checked)} />Publish now</label>
        </div>
        <DialogFooter><Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button><Button disabled={pending || Boolean(parseError) || note.trim().length < 5} onClick={() => run(templateId, json, note, publish)}>{pending && <Loader2 className="animate-spin" />}Save version</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
