import { eq } from "drizzle-orm";
import { requireActor } from "@/server/auth/session";
import { withActor } from "@/server/db";
import { employeeLeaves } from "@/server/db/schema";
import { PageHeader, StatusBadge } from "@/components/common";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/form-dialog";
import { PasswordForm } from "./password-form";
import { leaveForm } from "@/actions/misc";
import { ROLE_LABELS } from "@/lib/format";
import { fmtDate } from "@/lib/time";
import { permissionsFor, PERMISSIONS } from "@/server/auth/permissions";

export const metadata = { title: "Account" };

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ force?: string }> }) {
  const actor = await requireActor();
  const force = (await searchParams).force === "1" || actor.mustChangePassword;
  const { leaves, perms } = await withActor(actor, async (tx) => ({ leaves: await tx.select().from(employeeLeaves).where(eq(employeeLeaves.employeeId, actor.id)), perms: await permissionsFor(tx, actor.role) }));
  return (
    <>
      <PageHeader title="Account & security" description={`${actor.name} · ${actor.email} · ${ROLE_LABELS[actor.role]}`} />
      {force && <Alert variant="warning" className="mb-4"><AlertDescription>You must change your temporary password before using Quantum Care OS.</AlertDescription></Alert>}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card><CardHeader><CardTitle>Change password</CardTitle><CardDescription>Accounts lock for 15 minutes after 5 failed sign-in attempts. Sessions expire after 12 hours of inactivity (7 days maximum).</CardDescription></CardHeader><CardContent><PasswordForm force={force} /></CardContent></Card>
        {!force && (
          <div className="space-y-6">
            <Card>
              <CardHeader><CardTitle>Leave</CardTitle><CardDescription>Approved leave is excluded from your performance metrics. Your team leader approves requests.</CardDescription></CardHeader>
              <CardContent className="space-y-3 text-sm">
                <FormDialog trigger={<Button variant="outline">Request leave</Button>} title="Request leave" action={leaveForm} fields={[{ name: "leaveType", label: "Type", type: "select", required: true, options: ["casual", "sick", "earned", "other"].map((x) => ({ value: x, label: x })) }, { name: "startDate", label: "From", type: "date", required: true }, { name: "endDate", label: "To", type: "date", required: true }, { name: "reason", label: "Reason", type: "textarea" }]} />
                {leaves.map((l) => <div key={l.id} className="flex justify-between"><span>{fmtDate(l.startDate)} → {fmtDate(l.endDate)} · {l.leaveType}</span><StatusBadge status={l.status === "requested" ? "pending" : l.status} /></div>)}
              </CardContent>
            </Card>
            <Card><CardHeader><CardTitle>Your permissions</CardTitle><CardDescription>Enforced on the server and by database row-level security</CardDescription></CardHeader><CardContent><ul className="grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">{perms.sort().map((p) => <li key={p}>✓ {PERMISSIONS[p as keyof typeof PERMISSIONS] ?? p}</li>)}</ul></CardContent></Card>
          </div>
        )}
      </div>
    </>
  );
}
