import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { Lookups } from "@/server/services/lookups";

export type FilterValues = { from?: string; to?: string; teamId?: string; nutritionistId?: string; planId?: string; phase?: string; followUp?: string; status?: string };

/** GET-form filters (works without JavaScript, shareable URLs). */
export function FilterBar({ values, lookups, action, show = ["from", "to", "teamId", "nutritionistId", "planId", "phase", "followUp"], extra }: { values: FilterValues; lookups: Lookups; action: string; show?: (keyof FilterValues)[]; extra?: React.ReactNode }) {
  const has = (k: keyof FilterValues) => show.includes(k);
  return (
    <form action={action} className="flex flex-wrap items-end gap-2 rounded-xl border bg-card p-3 no-print">
      {has("from") && <div className="space-y-1"><Label htmlFor="f-from" className="text-xs">From</Label><Input id="f-from" type="date" name="from" defaultValue={values.from} className="h-8 w-[140px]" /></div>}
      {has("to") && <div className="space-y-1"><Label htmlFor="f-to" className="text-xs">To</Label><Input id="f-to" type="date" name="to" defaultValue={values.to} className="h-8 w-[140px]" /></div>}
      {has("teamId") && (
        <div className="w-[150px] space-y-1"><Label htmlFor="f-team" className="text-xs">Team</Label>
          <NativeSelect id="f-team" name="teamId" defaultValue={values.teamId ?? ""} className="h-8"><option value="">All teams</option>{lookups.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</NativeSelect></div>
      )}
      {has("nutritionistId") && (
        <div className="w-[170px] space-y-1"><Label htmlFor="f-emp" className="text-xs">Employee</Label>
          <NativeSelect id="f-emp" name="nutritionistId" defaultValue={values.nutritionistId ?? ""} className="h-8"><option value="">All employees</option>{lookups.staff.filter((s) => s.role !== "super_admin").map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</NativeSelect></div>
      )}
      {has("planId") && (
        <div className="w-[190px] space-y-1"><Label htmlFor="f-plan" className="text-xs">Membership plan</Label>
          <NativeSelect id="f-plan" name="planId" defaultValue={values.planId ?? ""} className="h-8"><option value="">All plans</option>{lookups.plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</NativeSelect></div>
      )}
      {has("phase") && (
        <div className="w-[150px] space-y-1"><Label htmlFor="f-phase" className="text-xs">Journey stage</Label>
          <NativeSelect id="f-phase" name="phase" defaultValue={values.phase ?? ""} className="h-8"><option value="">All stages</option><option value="1">1 · Onboarding</option><option value="2">2 · Implementation</option><option value="3">3 · Monitoring</option><option value="4">4 · Evaluation</option></NativeSelect></div>
      )}
      {has("followUp") && (
        <div className="w-[170px] space-y-1"><Label htmlFor="f-fu" className="text-xs">Follow-up status</Label>
          <NativeSelect id="f-fu" name="followUp" defaultValue={values.followUp ?? ""} className="h-8">
            <option value="">Any</option><option value="overdue">Overdue follow-ups</option><option value="due_today">Due today</option><option value="no_contact">No recent contact</option><option value="unresponsive">Not responding</option><option value="unassigned">Unassigned</option><option value="onboarding">Onboarding open</option><option value="escalated">Open escalation</option><option value="renewal">Renewal approaching</option>
          </NativeSelect></div>
      )}
      {has("status") && (
        <div className="w-[150px] space-y-1"><Label htmlFor="f-st" className="text-xs">Status</Label>
          <NativeSelect id="f-st" name="status" defaultValue={values.status ?? ""} className="h-8"><option value="">Any</option><option value="open">Open</option><option value="completed">Completed</option><option value="unsuccessful">Unable to reach</option><option value="escalated">Escalated</option></NativeSelect></div>
      )}
      {extra}
      <Button type="submit" size="sm">Apply</Button>
      <Button type="reset" size="sm" variant="ghost" asChild><a href={action}>Reset</a></Button>
    </form>
  );
}
