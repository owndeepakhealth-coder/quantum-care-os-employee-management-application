import Link from "next/link";
import { load } from "@/server/page";
import { listDuplicateReviews } from "@/server/services/patients";
import { PageHeader, StatusBadge, EmptyState } from "@/components/common";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/form-dialog";
import { resolveDuplicateAction } from "@/actions/patients";
import type { FieldValue } from "@/components/form-dialog";
import { fmtDateTime } from "@/lib/time";

export const metadata = { title: "Duplicate reviews" };

async function resolveForm(id: string, v: Record<string, FieldValue>) {
  "use server";
  return resolveDuplicateAction(id, String(v.decision) as "dismissed", String(v.note ?? ""));
}

export default async function DuplicatesPage() {
  const { data } = await load((tx, actor) => listDuplicateReviews(tx, actor));
  return (
    <>
      <PageHeader title="Duplicate patient reviews" description="Incoming records (CSV imports, GoHighLevel webhooks) that matched existing patients by the configured rules (phone, email, name + age). Nothing is merged automatically." />
      {data.length ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {data.map((r) => (
            <Card key={r.id}>
              <CardHeader><CardTitle className="flex items-center justify-between gap-2">{r.candidateName}<StatusBadge status={r.status === "open" ? "pending" : r.status === "created_new" ? "approved" : "muted"} label={r.status.replace("_", " ")} /></CardTitle><CardDescription>Source: {r.source} · {fmtDateTime(r.createdAt)} · {r.matchReasons.join(", ")}</CardDescription></CardHeader>
              <CardContent className="space-y-3 text-sm">
                <p className="text-muted-foreground">Incoming: {String(r.candidate.phone ?? "")} {r.candidate.email ? `· ${String(r.candidate.email)}` : ""}</p>
                <div><p className="text-xs text-muted-foreground">Matches</p>{r.matches.map((m) => <Link key={m.id} href={`/patients/${m.id}`} className="block hover:underline">{m.name} ({m.code})</Link>)}</div>
                {r.status === "open" ? (
                  <FormDialog trigger={<Button size="sm">Resolve</Button>} title={`Resolve: ${r.candidateName}`} action={resolveForm.bind(null, r.id)} fields={[
                    { name: "decision", label: "Decision", type: "select", required: true, options: [{ value: "dismissed", label: "Same person — discard incoming record" }, { value: "merged", label: "Same person — details merged manually" }, { value: "created_new", label: "Different person — create new patient" }] },
                    { name: "note", label: "Note", type: "textarea", required: true },
                  ]} />
                ) : <p className="text-xs text-muted-foreground">{r.resolutionNote}</p>}
              </CardContent>
            </Card>
          ))}
        </div>
      ) : <EmptyState title="No duplicate reviews" />}
    </>
  );
}
