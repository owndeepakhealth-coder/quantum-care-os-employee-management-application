"use client";
import { useState } from "react";
import { Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { Avatar } from "@/components/ui/avatar";
import { addCommentAction } from "@/actions/tasks";
import { useAction } from "@/hooks/use-action";

export type CommentView = { id: string; body: string; kind: string; authorName: string; authorRole: string; createdAt: string };

export function CommentThread({ entityType, entityId, patientId, comments, allowKinds = false, placeholder }: { entityType: "patient" | "task" | "escalation"; entityId: string; patientId: string | null; comments: CommentView[]; allowKinds?: boolean; placeholder?: string }) {
  const [body, setBody] = useState("");
  const [kind, setKind] = useState<"comment" | "note" | "handover">(allowKinds ? "note" : "comment");
  const { run, pending } = useAction(addCommentAction, {
    onSuccess: (d) => {
      setBody("");
      if (d.blocked.length) toast.warning(`Not notified (no access to this patient): ${d.blocked.join(", ")}`);
    },
    success: "Posted",
  });
  return (
    <div className="space-y-4">
      <form onSubmit={(e) => { e.preventDefault(); run({ entityType, entityId, patientId, body, kind }); }} className="space-y-2">
        <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={3} placeholder={placeholder ?? "Write an internal note. Mention colleagues with @handle (e.g. @priya.sharma)."} aria-label="Internal note" />
        <div className="flex items-center justify-between gap-2">
          {allowKinds ? (
            <NativeSelect value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} className="w-44" aria-label="Note type">
              <option value="note">Internal note</option>
              <option value="handover">Handover note</option>
            </NativeSelect>
          ) : <span className="text-xs text-muted-foreground">Visible only to staff with access to this patient.</span>}
          <Button type="submit" size="sm" disabled={pending || body.trim().length < 2}>{pending ? <Loader2 className="animate-spin" /> : <Send />}Post</Button>
        </div>
      </form>
      <ul className="space-y-3">
        {comments.map((c) => (
          <li key={c.id} className="flex gap-3">
            <Avatar name={c.authorName} />
            <div className="min-w-0 flex-1 rounded-lg bg-muted/50 px-3 py-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{c.authorName}</span>
                <span className="capitalize">{c.authorRole.replace("_", " ")}</span>
                {c.kind === "handover" && <span className="rounded bg-warning/20 px-1.5 font-medium text-warning-foreground dark:text-warning">Handover</span>}
                <span className="ml-auto">{c.createdAt}</span>
              </div>
              <p className="mt-1 text-sm whitespace-pre-wrap">{c.body.split(/(@[a-z0-9._-]+)/gi).map((part, i) => part.startsWith("@") ? <span key={i} className="font-medium text-info">{part}</span> : part)}</p>
            </div>
          </li>
        ))}
        {!comments.length && <li className="text-sm text-muted-foreground">No notes yet.</li>}
      </ul>
    </div>
  );
}
