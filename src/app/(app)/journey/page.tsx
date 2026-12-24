import Link from "next/link";
import { load } from "@/server/page";
import { listPatients } from "@/server/services/patients";
import { progressForPatients } from "@/server/services/journeys";
import { lookups } from "@/server/services/lookups";
import { PageHeader } from "@/components/common";
import { FilterBar } from "@/components/dashboard/filter-bar";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { DEFAULT_90_DAY_TEMPLATE } from "@/server/defaults";

export const metadata = { title: "Patient Journey" };

export default async function JourneyBoard({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { actor, data } = await load(async (tx, actor) => {
    const list = await listPatients(tx, actor, { status: "active", teamId: sp.teamId || undefined, nutritionistId: sp.nutritionistId || undefined, planId: sp.planId || undefined, followUp: (sp.followUp as never) || undefined, mine: actor.role === "nutritionist", limit: 500 });
    const prog = await progressForPatients(tx, list.map((p) => p.id));
    return { list: list.map((p) => ({ ...p, j: prog.get(p.id) })), lookups: await lookups(tx) };
  });
  const phases = DEFAULT_90_DAY_TEMPLATE.phases;
  const col = (n: number | null) => data.list.filter((p) => (p.j?.phase ?? 0) === n || (n === 0 && !p.j?.phase));
  return (
    <>
      <PageHeader title="Patient journey board" description="Every active patient by current phase of their care cycle. Progress counts completed applicable milestones — not days elapsed." />
      {actor.role !== "nutritionist" && <div className="mb-4"><FilterBar values={sp} lookups={data.lookups} action="/journey" show={["teamId", "nutritionistId", "planId", "followUp"]} /></div>}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
        {[...phases.map((p) => ({ n: p.number, name: p.name, sub: `Days ${p.startDay}–${p.endDay}` })), { n: 0, name: "Cycle review / complete", sub: "All milestones closed" }].map((c) => {
          const items = col(c.n);
          return (
            <section key={c.n} className="flex flex-col rounded-xl bg-muted/50 p-3">
              <header className="mb-3 flex items-start justify-between gap-2 px-1">
                <div><h2 className="text-sm font-semibold">{c.n ? `${c.n}. ` : ""}{c.name}</h2><p className="text-xs text-muted-foreground">{c.sub}</p></div>
                <Badge variant="secondary">{items.length}</Badge>
              </header>
              <div className="space-y-2">
                {items.map((p) => (
                  <Link key={p.id} href={`/patients/${p.id}?tab=journey`} className="block rounded-lg border bg-card p-3 shadow-xs transition-shadow hover:shadow-md">
                    <div className="flex items-start justify-between gap-2"><p className="truncate text-sm font-medium">{p.fullName}</p>{p.overdueCount > 0 && <Badge variant="destructive">{p.overdueCount}</Badge>}</div>
                    <p className="text-xs text-muted-foreground">{p.patientCode} · Day {p.j?.dayNumber ?? 0}{p.j && p.j.cycle > 1 ? ` · cycle ${p.j.cycle}` : ""}</p>
                    <div className="mt-2 flex items-center gap-2"><Progress value={(p.j?.progress ?? 0) * 100} className="h-1.5" aria-label="Progress" /><span className="text-xs tabular text-muted-foreground">{Math.round((p.j?.progress ?? 0) * 100)}%</span></div>
                    <p className="mt-1.5 truncate text-xs">{p.nextTaskTitle ?? "No open actions"}</p>
                    {actor.role !== "nutritionist" && <p className="truncate text-[11px] text-muted-foreground">{p.nutritionistName ?? "Unassigned"}</p>}
                  </Link>
                ))}
                {!items.length && <p className="px-1 py-4 text-center text-xs text-muted-foreground">No patients</p>}
              </div>
            </section>
          );
        })}
      </div>
    </>
  );
}
