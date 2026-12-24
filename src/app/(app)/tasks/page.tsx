import Link from "next/link";
import { load, perms } from "@/server/page";
import { listTasks, verificationQueue, type TaskScope } from "@/server/services/tasks";
import { taskTypes } from "@/server/db/schema";
import { toCard } from "@/server/views";
import { PageHeader, EmptyState, TabLinks } from "@/components/common";
import { TaskCard } from "@/components/tasks/task-card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { ledTeamIds } from "@/server/services/assignment";

export const metadata = { title: "Today's Tasks" };

const SCOPES: [TaskScope, string][] = [["today", "Today"], ["overdue", "Overdue"], ["upcoming7", "Next 7 days"], ["upcoming30", "Next 30 days"], ["completed", "Completed"]];

export default async function TasksPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const scope = (sp.tab ?? sp.scope ?? "today") as TaskScope;
  const who = (sp.who ?? "me") as "me" | "team" | "all";
  const { actor, data } = await load(async (tx, actor) => {
    const p = await perms(tx, actor, ["tasks.verify"]);
    const isLeader = actor.role === "team_leader" && (await ledTeamIds(tx, actor.id)).length > 0;
    const effectiveWho = who === "all" && actor.role !== "super_admin" ? "me" : who === "team" && !isLeader && actor.role !== "super_admin" ? "me" : who;
    const items = scope === "verification" ? [] : await listTasks(tx, actor, { scope, assigneeId: effectiveWho, q: sp.q, limit: 200 });
    const queue = p["tasks.verify"] ? await verificationQueue(tx, actor) : [];
    const min = new Map((await tx.select({ c: taskTypes.code, m: taskTypes.minSummaryChars }).from(taskTypes)).map((r) => [r.c, r.m]));
    return { items: items.map((t) => toCard(t, actor, min)), queueCount: queue.length, canVerify: p["tasks.verify"], isLeader, who: effectiveWho };
  });
  const base = `/tasks?who=${data.who}${sp.q ? `&q=${encodeURIComponent(sp.q)}` : ""}`;
  const tabs: [string, string, number?][] = SCOPES.map(([k, l]) => [k, l, k === scope ? data.items.length : undefined]);
  if (data.canVerify) tabs.push(["verification", "Evidence review", data.queueCount]);
  return (
    <>
      <PageHeader title="Tasks" description="Every journey activity, retry and consultation with a due time. Overdue items stay here until an outcome is recorded — dismissing a notification never closes a task." />
      <form action="/tasks" className="mb-3 flex flex-wrap gap-2">
        <input type="hidden" name="tab" value={scope} />
        <Input name="q" defaultValue={sp.q} placeholder="Filter by patient, ID or task…" className="max-w-xs" />
        {(actor.role === "super_admin" || data.isLeader) && (
          <NativeSelect name="who" defaultValue={data.who} className="w-44" aria-label="Whose tasks">
            <option value="me">My tasks</option>
            {data.isLeader && <option value="team">My team</option>}
            {actor.role === "super_admin" && <option value="all">Everyone</option>}
          </NativeSelect>
        )}
        <Button type="submit" variant="outline">Apply</Button>
      </form>
      <TabLinks tabs={tabs} active={scope} base={base} />
      {scope === "verification" ? (
        <EmptyState title="Evidence review has moved" description="Review queues live in Team Management." action={<Button asChild size="sm"><Link href="/team?tab=reviews">Open review queue</Link></Button>} />
      ) : data.items.length ? (
        <div className="grid gap-3 xl:grid-cols-2">{data.items.map((t) => <TaskCard key={t.id} task={t} showAssignee={data.who !== "me"} />)}</div>
      ) : (
        <EmptyState title={scope === "overdue" ? "No overdue tasks" : "No tasks here"} description={scope === "today" ? "You're all caught up for today." : undefined} />
      )}
    </>
  );
}
