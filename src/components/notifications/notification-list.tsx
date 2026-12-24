"use client";
import Link from "next/link";
import { AlarmClock, Bell, CheckCheck, Clock, Coins, MessageSquare, AtSign, Siren, UserPlus, Wallet, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useAction } from "@/hooks/use-action";
import { markReadAction, snoozeAction } from "@/actions/misc";
import { cn } from "@/lib/utils";

const ICON = { reminder: Bell, overdue: AlarmClock, escalation: Siren, assignment: UserPlus, mention: AtSign, reward: Coins, redemption: Wallet, message: MessageSquare, system: Info } as const;

export type NotificationView = { id: string; category: keyof typeof ICON; title: string; body: string; link: string | null; isRead: boolean; priority: string; when: string; snoozedUntil?: string | null };

export function NotificationList({ items, snoozed = false }: { items: NotificationView[]; snoozed?: boolean }) {
  const mark = useAction(markReadAction);
  const sn = useAction(snoozeAction);
  return (
    <div className="space-y-3">
      {!snoozed && items.some((i) => !i.isRead) && <div className="flex justify-end"><Button size="sm" variant="outline" onClick={() => mark.run("all")} disabled={mark.pending}><CheckCheck />Mark all as read</Button></div>}
      <ul className="divide-y rounded-xl border bg-card">
        {items.map((n) => {
          const Icon = ICON[n.category] ?? Bell;
          return (
            <li key={n.id} className={cn("flex gap-3 px-4 py-3", !n.isRead && "bg-accent/30")}>
              <span className={cn("mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full", n.category === "overdue" || n.category === "escalation" ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground")}><Icon className="size-4" /></span>
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2">
                  <p className={cn("text-sm", !n.isRead && "font-semibold")}>{n.title}</p>
                  <span className="shrink-0 text-xs text-muted-foreground">{n.when}</span>
                </div>
                {n.body && <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{n.body}</p>}
                {n.snoozedUntil && <p className="mt-1 text-xs text-muted-foreground"><Clock className="mr-1 inline size-3" />Snoozed until {n.snoozedUntil}</p>}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {n.link && <Button size="sm" variant="outline" asChild><Link href={n.link} onClick={() => !n.isRead && mark.run([n.id])}>Open</Link></Button>}
                  {!n.isRead && <Button size="sm" variant="ghost" onClick={() => mark.run([n.id])}>Mark read</Button>}
                  {!snoozed && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild><Button size="sm" variant="ghost"><Clock />Snooze</Button></DropdownMenuTrigger>
                      <DropdownMenuContent>
                        <DropdownMenuItem onClick={() => sn.run(n.id, "1h")}>1 hour</DropdownMenuItem>
                        <DropdownMenuItem onClick={() => sn.run(n.id, "3h")}>3 hours</DropdownMenuItem>
                        <DropdownMenuItem onClick={() => sn.run(n.id, "tomorrow")}>Tomorrow 9:00 AM</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              </div>
            </li>
          );
        })}
        {!items.length && <li className="px-4 py-10 text-center text-sm text-muted-foreground">You&apos;re all caught up.</li>}
      </ul>
    </div>
  );
}
