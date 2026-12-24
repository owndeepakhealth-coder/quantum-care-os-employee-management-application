import { requireActor } from "@/server/auth/session";
import { withActor } from "@/server/db";
import { unreadCount } from "@/server/services/notifications";
import { unreadMessageCount } from "@/server/services/collaboration";
import { escalations } from "@/server/db/schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import { NAV } from "@/components/shell/nav";
import { Brand, SidebarNav } from "@/components/shell/sidebar";
import { Topbar } from "@/components/shell/topbar";
import { ROLE_LABELS } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const actor = await requireActor();
  const badges = await withActor(actor, async (tx) => {
    const [esc] = await tx.select({ c: sql<number>`count(*)::int` }).from(escalations).where(and(eq(escalations.ownerId, actor.id), inArray(escalations.status, ["open", "acknowledged", "in_progress"])));
    return { notifications: await unreadCount(tx, actor), messages: await unreadMessageCount(tx, actor), escalations: esc?.c ?? 0 };
  });
  const items = NAV.filter((n) => !n.roles || n.roles.includes(actor.role));
  const patientsLabel = actor.role === "nutritionist" ? "My Patients" : "Patients";
  return (
    <div className="flex min-h-screen">
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-64 flex-col bg-sidebar text-sidebar-foreground lg:flex">
        <Brand />
        <div className="flex-1 overflow-y-auto pb-4"><SidebarNav items={items} badges={badges} patientsLabel={patientsLabel} /></div>
        <div className="border-t border-sidebar-border px-6 py-4 text-[11px] leading-relaxed text-sidebar-muted">
          Confidential health information. Access is restricted and audited.
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col lg:pl-64">
        <Topbar user={{ name: actor.name, roleLabel: ROLE_LABELS[actor.role], email: actor.email }} items={items} badges={badges} patientsLabel={patientsLabel} />
        <main className="mx-auto w-full max-w-[1400px] flex-1 px-3 py-5 sm:px-6 sm:py-6">{children}</main>
      </div>
    </div>
  );
}
