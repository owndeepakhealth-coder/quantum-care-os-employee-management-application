import Link from "next/link";
import { load } from "@/server/page";
import { conversationMessages, listConversations } from "@/server/services/collaboration";
import { lookups } from "@/server/services/lookups";
import { PageHeader, EmptyState } from "@/components/common";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Avatar } from "@/components/ui/avatar";
import { FormDialog } from "@/components/form-dialog";
import { Composer, AutoRefresh, ScrollToBottom } from "@/components/messages/composer";
import { newConversationForm } from "@/actions/misc";
import { fmtDateTime, fmtRelative } from "@/lib/time";
import { cn } from "@/lib/utils";
import { CheckCheck, PenSquare } from "lucide-react";

export const metadata = { title: "Messages" };

export default async function MessagesPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const sp = await searchParams;
  const { actor, data } = await load(async (tx, actor) => {
    const convs = await listConversations(tx, actor);
    const current = sp.c ?? convs[0]?.id;
    const thread = current ? await conversationMessages(tx, actor, current) : null;
    return { convs, current, thread, staff: (await lookups(tx)).staff.filter((s) => s.id !== actor.id) };
  });
  const last = data.thread?.messages.at(-1);
  const seenBy = last && last.m.senderId === actor.id ? data.thread!.participants.filter((p) => p.userId !== actor.id && p.lastReadAt && p.lastReadAt >= last.m.createdAt).map((p) => p.name) : [];
  return (
    <>
      <AutoRefresh />
      <PageHeader title="Messages" description="Staff-to-staff conversations. Do not share patient clinical details here — use patient notes, which are access-controlled per patient."
        actions={<FormDialog trigger={<Button><PenSquare />New message</Button>} title="New message" action={newConversationForm} submitLabel="Send" fields={[
          { name: "participants", label: "To", type: "multicheck", wide: true, options: data.staff.map((s) => ({ value: s.id, label: s.name })) },
          { name: "title", label: "Subject (optional, for group threads)" },
          { name: "message", label: "Message", type: "textarea", required: true },
        ]} />} />
      {data.convs.length ? (
        <Card className="grid gap-0 overflow-hidden py-0 md:grid-cols-[300px_1fr]">
          <ul className="max-h-[70vh] divide-y overflow-y-auto border-r">
            {data.convs.map((c) => (
              <li key={c.id}>
                <Link href={`/messages?c=${c.id}`} className={cn("flex gap-3 px-4 py-3 hover:bg-muted/50", c.id === data.current && "bg-accent/50")}>
                  <Avatar name={c.names ?? "?"} />
                  <div className="min-w-0 flex-1">
                    <div className="flex justify-between gap-2"><p className={cn("truncate text-sm", c.unread && "font-semibold")}>{c.title ?? c.names}</p>{c.unread > 0 && <span className="rounded-full bg-success px-1.5 text-[11px] font-semibold text-white">{c.unread}</span>}</div>
                    <p className="truncate text-xs text-muted-foreground">{c.preview}</p>
                    <p className="text-[11px] text-muted-foreground">{fmtRelative(c.last_message_at)}</p>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
          {data.thread ? (
            <div className="flex max-h-[70vh] flex-col">
              <div className="border-b px-4 py-3 text-sm font-medium">{data.thread.participants.filter((p) => p.userId !== actor.id).map((p) => p.name).join(", ")}</div>
              <div className="flex-1 space-y-3 overflow-y-auto p-4">
                {data.thread.messages.map((m) => {
                  const mine = m.m.senderId === actor.id;
                  return (
                    <div key={m.m.id} className={cn("flex", mine ? "justify-end" : "justify-start")}>
                      <div className={cn("max-w-[75%] rounded-2xl px-3 py-2 text-sm", mine ? "bg-primary text-primary-foreground" : "bg-muted")}>
                        {!mine && <p className="mb-0.5 text-xs font-medium">{m.senderName}</p>}
                        <p className="whitespace-pre-wrap">{m.m.body}</p>
                        <p className={cn("mt-1 text-[10px]", mine ? "text-primary-foreground/70" : "text-muted-foreground")}>{fmtDateTime(m.m.createdAt)}</p>
                      </div>
                    </div>
                  );
                })}
                {seenBy.length > 0 && <p className="flex items-center justify-end gap-1 text-[11px] text-muted-foreground"><CheckCheck className="size-3" />Read by {seenBy.join(", ")}</p>}
                <ScrollToBottom />
              </div>
              <Composer conversationId={data.current!} />
            </div>
          ) : <div className="p-8"><EmptyState title="Select a conversation" /></div>}
        </Card>
      ) : <EmptyState title="No conversations yet" description="Start a conversation with your team leader or a colleague." />}
    </>
  );
}
