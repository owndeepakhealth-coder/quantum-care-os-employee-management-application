import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { ArrowUpRight, Inbox } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export function PageHeader({ title, description, actions, eyebrow }: { title: string; description?: React.ReactNode; actions?: React.ReactNode; eyebrow?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between fade-in">
      <div className="min-w-0 space-y-1">
        {eyebrow && <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{eyebrow}</div>}
        <h1 className="font-heading text-2xl font-semibold tracking-tight sm:text-[26px]">{title}</h1>
        {description && <p className="max-w-3xl text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

const TONES = {
  default: "text-foreground",
  success: "text-success",
  warning: "text-warning-foreground dark:text-warning",
  danger: "text-destructive",
  info: "text-info",
} as const;

export function StatCard({ label, value, hint, icon: Icon, tone = "default", href }: { label: string; value: React.ReactNode; hint?: React.ReactNode; icon?: LucideIcon; tone?: keyof typeof TONES; href?: string }) {
  const body = (
    <Card className={cn("gap-1.5 px-4 py-4 transition-shadow", href && "hover:shadow-md")}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        {Icon && <Icon className={cn("size-4", tone === "default" ? "text-muted-foreground" : TONES[tone])} aria-hidden />}
      </div>
      <div className={cn("font-heading text-2xl font-semibold tabular", TONES[tone])}>{value}</div>
      {hint && <div className="flex items-center gap-1 text-xs text-muted-foreground">{hint}{href && <ArrowUpRight className="ml-auto size-3" aria-hidden />}</div>}
    </Card>
  );
  return href ? <Link href={href} className="block rounded-xl focus-visible:outline-2">{body}</Link> : body;
}

export function EmptyState({ title, description, action, icon: Icon = Inbox }: { title: string; description?: string; action?: React.ReactNode; icon?: LucideIcon }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-6 py-10 text-center">
      <Icon className="size-8 text-muted-foreground/60" aria-hidden />
      <p className="font-medium">{title}</p>
      {description && <p className="max-w-sm text-sm text-muted-foreground">{description}</p>}
      {action}
    </div>
  );
}

type Variant = "success" | "warning" | "destructive" | "info" | "muted" | "secondary" | "outline" | "default";
const STATUS: Record<string, [string, Variant]> = {
  open: ["Open", "info"],
  in_progress: ["In progress", "warning"],
  completed: ["Completed", "success"],
  unsuccessful: ["Unable to reach", "muted"],
  escalated: ["Escalated", "destructive"],
  not_applicable: ["Not applicable", "muted"],
  cancelled: ["Cancelled", "muted"],
  overdue: ["Overdue", "destructive"],
  pending: ["Pending", "secondary"],
  upcoming: ["Upcoming", "outline"],
  // verification
  not_required: ["—", "muted"],
  approved: ["Approved", "success"],
  rejected: ["Rejected", "destructive"],
  // engagement
  new: ["New", "info"],
  engaged: ["Engaged", "success"],
  at_risk: ["At risk", "warning"],
  unresponsive: ["Not responding", "destructive"],
  // escalation
  acknowledged: ["Acknowledged", "warning"],
  resolved: ["Resolved", "success"],
  // redemption
  requested: ["Requested", "info"],
  under_review: ["Under review", "warning"],
  processing: ["Processing", "warning"],
  paid: ["Paid", "success"],
  failed: ["Failed", "destructive"],
  // onboarding / membership
  active: ["Active", "success"],
  expired: ["Expired", "muted"],
  erased: ["Erased", "muted"],
  paused: ["Paused", "muted"],
  // severity / priority
  low: ["Low", "muted"],
  normal: ["Normal", "secondary"],
  medium: ["Medium", "warning"],
  high: ["High", "warning"],
  urgent: ["Urgent", "destructive"],
  critical: ["Critical", "destructive"],
  granted: ["Granted", "success"],
  withdrawn: ["Withdrawn", "destructive"],
  draft: ["Draft", "secondary"],
  published: ["Published", "success"],
  archived: ["Archived", "muted"],
  retired: ["Retired", "muted"],
  sent: ["Sent", "success"],
  skipped: ["Skipped", "muted"],
  received: ["Received", "info"],
  processed: ["Processed", "success"],
  ignored: ["Ignored", "muted"],
  duplicate: ["Duplicate", "muted"],
  scheduled: ["Scheduled", "info"],
  no_show: ["No show", "muted"],
  upheld: ["Upheld", "success"],
  denied: ["Denied", "destructive"],
  nominated: ["Nominated", "info"],
};

export function StatusBadge({ status, label, className }: { status: string; label?: string; className?: string }) {
  const [text, variant] = STATUS[status] ?? [status.replace(/_/g, " "), "secondary" as Variant];
  return <Badge variant={variant} className={cn("capitalize-first", className)}>{label ?? text}</Badge>;
}

export function Section({ title, description, action, children, className }: { title: string; description?: string; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("space-y-3", className)}>
      <div className="flex items-end justify-between gap-2">
        <div>
          <h2 className="font-heading text-base font-semibold">{title}</h2>
          {description && <p className="text-xs text-muted-foreground">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export function KeyValue({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
      {items.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{k}</dt>
          <dd className="truncate text-sm">{v ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

export function TabLinks({ tabs, active, base }: { tabs: [string, string, number?][]; active: string; base: string }) {
  return (
    <div className="mb-4 flex gap-1 overflow-x-auto rounded-lg bg-muted p-1 text-sm" role="tablist">
      {tabs.map(([key, label, count]) => (
        <Link
          key={key}
          href={`${base}${base.includes("?") ? "&" : "?"}tab=${key}`}
          role="tab"
          aria-selected={active === key}
          className={cn("flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium whitespace-nowrap transition-colors", active === key ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
        >
          {label}
          {count ? <span className="rounded-full bg-background px-1.5 text-[11px] tabular">{count}</span> : null}
        </Link>
      ))}
    </div>
  );
}

export function Meter({ value, label, tone = "success" }: { value: number | null; label?: string; tone?: "success" | "warning" | "destructive" | "info" }) {
  const v = value === null ? 0 : Math.max(0, Math.min(1, value));
  const bg = { success: "bg-success", warning: "bg-warning", destructive: "bg-destructive", info: "bg-info" }[tone];
  return (
    <div className="flex items-center gap-2" title={label}>
      <div className="h-1.5 w-full min-w-12 overflow-hidden rounded-full bg-muted" role="meter" aria-valuenow={Math.round(v * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
        <div className={cn("h-full rounded-full", bg)} style={{ width: `${v * 100}%` }} />
      </div>
      <span className="w-9 shrink-0 text-right text-xs tabular text-muted-foreground">{value === null ? "—" : `${Math.round(v * 100)}%`}</span>
    </div>
  );
}

export function DemoBanner() {
  if (process.env.DEMO_MODE !== "true") return null;
  return <div className="mb-4 rounded-lg border border-info/30 bg-info/8 px-3 py-2 text-xs text-muted-foreground">Demo environment — all patients and staff are fictional. Clinical thresholds are demo values, not clinician-approved.</div>;
}
