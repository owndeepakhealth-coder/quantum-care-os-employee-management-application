"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAction } from "@/hooks/use-action";
import { sendMessageAction } from "@/actions/misc";

export function Composer({ conversationId }: { conversationId: string }) {
  const [body, setBody] = useState("");
  const { run, pending } = useAction(sendMessageAction, { onSuccess: () => setBody("") });
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (body.trim()) run(conversationId, body); }} className="flex items-end gap-2 border-t p-3">
      <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={2} placeholder="Write a message… (@handle to mention)" aria-label="Message" className="min-h-12"
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (body.trim()) run(conversationId, body); } }} />
      <Button type="submit" disabled={pending || !body.trim()} aria-label="Send">{pending ? <Loader2 className="animate-spin" /> : <Send />}</Button>
    </form>
  );
}

/** Refreshes server data periodically so new messages and read receipts appear. */
export function AutoRefresh({ seconds = 15 }: { seconds?: number }) {
  const router = useRouter();
  const ref = useRef(router);
  useEffect(() => {
    const id = setInterval(() => { if (document.visibilityState === "visible") ref.current.refresh(); }, seconds * 1000);
    return () => clearInterval(id);
  }, [seconds]);
  return null;
}

export function ScrollToBottom() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.scrollIntoView({ block: "end" }); });
  return <div ref={ref} />;
}
