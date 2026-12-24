import Link from "next/link";
import { CalendarClock, Clock, Siren } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { StatusBadge } from "@/components/common";
import { fmtDateTime, fmtRelative } from "@/lib/time";
import { cn } from "@/lib/utils";

export type PatientCardData = {
  id: string; patientCode: string; fullName: string; nutritionistName: string | null; engagementStatus: string; onboardingStatus: string;
  lastContactAt: Date | null; nextTaskTitle: string | null; nextTaskDue: Date | null; overdueCount: number; openEscalations: number;
  progress?: number; phase?: number | null; dayNumber?: number; planName?: string | null; membershipEnd?: string | null; phoneLast4?: string | null;
};

const PHASES = ["", "Onboarding", "Implementation", "Monitoring", "Evaluation"];

export function PatientCard({ p, showNutritionist = false }: { p: PatientCardData; showNutritionist?: boolean }) {
  return (
    <Link href={`/patients/${p.id}`} className={cn("flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-xs transition-shadow hover:shadow-md fade-in", p.overdueCount > 0 && "border-destructive/30")}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-medium">{p.fullName}</p>
          <p className="text-xs text-muted-foreground tabular">{p.patientCode}{p.phoneLast4 ? ` · ••${p.phoneLast4}` : ""}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <StatusBadge status={p.engagementStatus} />
          {p.onboardingStatus !== "completed" && <Badge variant="info">Onboarding</Badge>}
        </div>
      </div>
      <div className="space-y-1">
        <div className="flex justify-between text-xs text-muted-foreground">
          <span>{p.phase ? `Phase ${p.phase} · ${PHASES[p.phase]}` : "Journey"}{p.dayNumber !== undefined ? ` · Day ${p.dayNumber}` : ""}</span>
          <span className="tabular">{Math.round((p.progress ?? 0) * 100)}%</span>
        </div>
        <Progress value={(p.progress ?? 0) * 100} aria-label="Journey progress" />
      </div>
      <div className="space-y-1 text-xs">
        <p className="flex items-center gap-1.5 truncate"><CalendarClock className="size-3.5 shrink-0 text-muted-foreground" /><span className="truncate">{p.nextTaskTitle ?? "No open actions"}</span>{p.nextTaskDue && <span className="ml-auto shrink-0 text-muted-foreground">{fmtDateTime(p.nextTaskDue)}</span>}</p>
        <p className="flex items-center gap-1.5 text-muted-foreground"><Clock className="size-3.5 shrink-0" />Last contact {fmtRelative(p.lastContactAt)}</p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {p.overdueCount > 0 && <Badge variant="destructive">{p.overdueCount} overdue</Badge>}
        {p.openEscalations > 0 && <Badge variant="warning"><Siren />{p.openEscalations} escalation</Badge>}
        {showNutritionist && <span className="ml-auto text-xs text-muted-foreground">{p.nutritionistName ?? "Unassigned"}</span>}
      </div>
    </Link>
  );
}
