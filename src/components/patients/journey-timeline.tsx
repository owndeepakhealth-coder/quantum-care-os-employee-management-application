import Link from "next/link";
import { AlarmClock, CheckCircle2, Circle, CircleDashed, CircleSlash, PhoneOff, Siren } from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { fmtDate } from "@/lib/time";
import type { JourneySummary } from "@/server/services/journeys";

const ICON = {
  completed: [CheckCircle2, "text-success", "Completed"],
  overdue: [AlarmClock, "text-destructive", "Overdue"],
  pending: [Circle, "text-info", "Due now"],
  upcoming: [CircleDashed, "text-muted-foreground", "Upcoming"],
  not_applicable: [CircleSlash, "text-muted-foreground", "Not applicable"],
  escalated: [Siren, "text-warning", "Escalated"],
  unsuccessful: [PhoneOff, "text-muted-foreground", "Unable to reach"],
} as const;

export function JourneyProgress({ s }: { s: NonNullable<JourneySummary> }) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-xs text-muted-foreground">Cycle {s.journey.cycleNumber} · {s.template.name} v{s.version.version}</p>
          <p className="font-heading text-lg font-semibold">Day {s.dayNumber} · Phase {s.currentPhase.number}: {s.currentPhase.name}</p>
        </div>
        <div className="text-right">
          <p className="font-heading text-2xl font-semibold tabular">{Math.round(s.progress * 100)}%</p>
          <p className={cn("text-xs", s.onTrack ? "text-success" : "text-warning-foreground dark:text-warning")}>{s.onTrack ? "On track" : "Behind plan"} · expected {Math.round(s.expectedProgress * 100)}%</p>
        </div>
      </div>
      <div className="relative">
        <Progress value={s.progress * 100} className="h-3" aria-label="Journey progress (completed applicable milestones)" />
        <span className="absolute top-[-3px] h-[18px] w-0.5 rounded bg-foreground/60" style={{ left: `${Math.min(100, s.expectedProgress * 100)}%` }} title="Expected progress today" aria-hidden />
      </div>
      <div className="grid grid-cols-4 gap-1 text-[11px] text-muted-foreground">
        {s.phases.map((p) => <div key={p.number} className={cn("truncate border-t-2 pt-1", p.number === s.currentPhase.number ? "border-success font-medium text-foreground" : "border-border")}>{p.number}. {p.name}<span className="block">Days {p.startDay}–{p.endDay}</span></div>)}
      </div>
      <p className="text-xs text-muted-foreground">Progress counts completed applicable milestones (weighted), not the passage of time. {s.counts.completed} completed · {s.counts.overdue} overdue · {s.counts.pending} pending · {s.counts.notApplicable} not applicable.</p>
    </div>
  );
}

export function JourneyTimeline({ s }: { s: NonNullable<JourneySummary> }) {
  return (
    <div className="space-y-6">
      {s.phases.map((phase) => {
        const items = s.milestones.filter((m) => m.phase === phase.number);
        if (!items.length) return null;
        return (
          <section key={phase.number}>
            <h3 className="mb-2 text-sm font-semibold">Phase {phase.number} · {phase.name} <span className="font-normal text-muted-foreground">(Days {phase.startDay}–{phase.endDay})</span></h3>
            <ol className="relative space-y-1 border-l-2 border-border pl-5">
              {items.map((m) => {
                const [Icon, color, label] = ICON[m.state as keyof typeof ICON] ?? ICON.upcoming;
                return (
                  <li key={m.id} className="relative">
                    <Icon className={cn("absolute top-2 -left-[29px] size-4 rounded-full bg-card", color)} aria-hidden />
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/50">
                      <div className="min-w-0">
                        {m.taskId ? <Link href={`/tasks/${m.taskId}`} className="text-sm font-medium hover:underline">{m.title}</Link> : <span className="text-sm font-medium">{m.title}</span>}
                        <p className="text-xs text-muted-foreground">Day {m.dayOffset} · {fmtDate(m.dueDate)}{!m.required ? " · when clinically indicated" : ""}{m.attempts > 1 ? ` · ${m.attempts} attempts` : ""}{m.statusReason ? ` · ${m.statusReason}` : ""}</p>
                      </div>
                      <span className={cn("text-xs font-medium", color)}>{label}</span>
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>
        );
      })}
    </div>
  );
}
