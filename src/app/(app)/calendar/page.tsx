import Link from "next/link";
import { ChevronLeft, ChevronRight, Link2 } from "lucide-react";
import { load } from "@/server/page";
import { calendarItems, ensureCalendarToken } from "@/server/services/calendar";
import { ledTeamIds } from "@/server/services/assignment";
import { PageHeader, StatusBadge } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ActionButton } from "@/components/form-dialog";
import { rotateCalendarTokenAction } from "@/actions/misc";
import { addDaysStr, dateStr, fmtTime, inTz, todayStr, zoned } from "@/lib/time";
import { cn } from "@/lib/utils";

export const metadata = { title: "Calendar" };

const pad = (n: number) => String(n).padStart(2, "0");

export default async function CalendarPage({ searchParams }: { searchParams: Promise<{ month?: string; day?: string; who?: string }> }) {
  const sp = await searchParams;
  const today = todayStr();
  const month = /^\d{4}-\d{2}$/.test(sp.month ?? "") ? sp.month! : today.slice(0, 7);
  const [y, m] = month.split("-").map(Number);
  const first = `${month}-01`;
  const startDow = (inTz(zoned(first, "12:00")).getDay() + 6) % 7;
  const gridStart = addDaysStr(first, -startDow);
  const days = Array.from({ length: 42 }, (_, i) => addDaysStr(gridStart, i));
  const selected = sp.day ?? (today.startsWith(month) ? today : first);
  const { actor, data } = await load(async (tx, actor) => {
    const led = actor.role === "team_leader" ? await ledTeamIds(tx, actor.id) : [];
    const who = sp.who === "team" && led.length ? "team" : sp.who === "all" && actor.role === "super_admin" ? "all" : "me";
    const items = await calendarItems(tx, actor, zoned(days[0]), zoned(addDaysStr(days[41], 1)), who);
    return { items, who, canTeam: led.length > 0, token: await ensureCalendarToken(tx, actor) };
  });
  const byDay = new Map<string, typeof data.items>();
  for (const it of data.items) { const k = dateStr(it.scheduledAt); byDay.set(k, [...(byDay.get(k) ?? []), it]); }
  const prev = `${m === 1 ? y - 1 : y}-${pad(m === 1 ? 12 : m - 1)}`;
  const next = `${m === 12 ? y + 1 : y}-${pad(m === 12 ? 1 : m + 1)}`;
  const label = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric" }).format(new Date(y, m - 1, 15));
  const q = (o: Record<string, string>) => `/calendar?${new URLSearchParams({ month, who: data.who, ...o })}`;
  const feed = `${process.env.APP_URL ?? "http://localhost:3000"}/api/calendar/${data.token}.ics`;
  const dayItems = byDay.get(selected) ?? [];
  return (
    <>
      <PageHeader title="Calendar" description="Scheduled follow-ups, reviews and consultations (Asia/Kolkata)."
        actions={<div className="flex gap-1">
          <Button variant={data.who === "me" ? "default" : "outline"} size="sm" asChild><Link href={`/calendar?month=${month}&who=me`}>Mine</Link></Button>
          {data.canTeam && <Button variant={data.who === "team" ? "default" : "outline"} size="sm" asChild><Link href={`/calendar?month=${month}&who=team`}>Team</Link></Button>}
          {actor.role === "super_admin" && <Button variant={data.who === "all" ? "default" : "outline"} size="sm" asChild><Link href={`/calendar?month=${month}&who=all`}>Everyone</Link></Button>}
        </div>} />
      <div className="grid gap-6 xl:grid-cols-4">
        <Card className="xl:col-span-3">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>{label}</CardTitle>
            <div className="flex gap-1">
              <Button size="icon-sm" variant="outline" asChild aria-label="Previous month"><Link href={q({ month: prev, day: `${prev}-01` })}><ChevronLeft /></Link></Button>
              <Button size="sm" variant="outline" asChild><Link href={`/calendar?who=${data.who}`}>Today</Link></Button>
              <Button size="icon-sm" variant="outline" asChild aria-label="Next month"><Link href={q({ month: next, day: `${next}-01` })}><ChevronRight /></Link></Button>
            </div>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-7 gap-px overflow-hidden rounded-lg border bg-border text-xs">
              {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="bg-muted px-2 py-1.5 font-medium text-muted-foreground">{d}</div>)}
              {days.map((d) => {
                const items = byDay.get(d) ?? [];
                const overdue = items.filter((i) => ["open", "in_progress"].includes(i.status) && i.dueAt < new Date()).length;
                return (
                  <Link key={d} href={q({ day: d })} className={cn("min-h-24 bg-card p-1.5 transition-colors hover:bg-accent/40", !d.startsWith(month) && "bg-muted/40 text-muted-foreground", d === selected && "ring-2 ring-inset ring-ring")}>
                    <div className="flex items-center justify-between"><span className={cn("flex size-6 items-center justify-center rounded-full tabular", d === today && "bg-primary text-primary-foreground")}>{Number(d.slice(8))}</span>{overdue > 0 && <span className="rounded bg-destructive/15 px-1 text-[10px] font-medium text-destructive">{overdue} overdue</span>}</div>
                    <ul className="mt-1 space-y-0.5">
                      {items.slice(0, 3).map((i) => <li key={i.id} className={cn("truncate rounded px-1 py-0.5", i.status === "completed" ? "bg-success/10 text-muted-foreground line-through" : i.category === "clinical" || i.category === "review" ? "bg-info/10" : "bg-muted")}>{fmtTime(i.scheduledAt)} {i.patientName.split(" ")[0]}</li>)}
                      {items.length > 3 && <li className="px-1 text-muted-foreground">+{items.length - 3} more</li>}
                    </ul>
                  </Link>
                );
              })}
            </div>
          </CardContent>
        </Card>
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>{new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long" }).format(new Date(`${selected}T12:00:00Z`))}</CardTitle><CardDescription>{dayItems.length} item(s)</CardDescription></CardHeader>
            <CardContent className="space-y-2">
              {dayItems.map((i) => (
                <Link key={i.id} href={`/tasks/${i.id}`} className="block rounded-lg border p-2.5 text-sm hover:bg-muted/40">
                  <div className="flex justify-between gap-2"><span className="font-medium">{fmtTime(i.scheduledAt)}</span><StatusBadge status={["open", "in_progress"].includes(i.status) && i.dueAt < new Date() ? "overdue" : i.status} /></div>
                  <p className="truncate">{i.title}</p>
                  <p className="truncate text-xs text-muted-foreground">{i.patientName} · {i.patientCode}{data.who !== "me" ? ` · ${i.assigneeName ?? "Unassigned"}` : ""}</p>
                </Link>
              ))}
              {!dayItems.length && <p className="text-sm text-muted-foreground">Nothing scheduled.</p>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle className="flex items-center gap-2"><Link2 className="size-4" />Subscribe in Google Calendar</CardTitle><CardDescription>Private read-only feed of your open tasks. Events show only the activity type and patient ID — no names or clinical details. Google Calendar → Other calendars → From URL.</CardDescription></CardHeader>
            <CardContent className="space-y-2">
              <Input readOnly value={feed} aria-label="Calendar feed URL" className="font-mono text-xs" />
              <ActionButton action={rotateCalendarTokenAction} confirm="Generate a new link? The current link will stop working." variant="ghost">Regenerate link</ActionButton>
              <p className="text-xs text-muted-foreground">Two-way Google Calendar API sync is an integration placeholder (not live).</p>
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}
