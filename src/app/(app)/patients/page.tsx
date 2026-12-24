import Link from "next/link";
import { FileUp, Plus, Copy, PhoneCall } from "lucide-react";
import { FormDialog } from "@/components/form-dialog";
import { bulkReviewCallsForm } from "@/actions/forms";
import { REVIEW_CALL_INTERVALS } from "@/server/services/review-calls";
import { addDaysStr, todayStr } from "@/lib/time";
import { load, perms } from "@/server/page";
import { listPatients } from "@/server/services/patients";
import { progressForPatients } from "@/server/services/journeys";
import { lookups } from "@/server/services/lookups";
import { PageHeader, EmptyState } from "@/components/common";
import { PatientCard } from "@/components/patients/patient-card";
import { FilterBar } from "@/components/dashboard/filter-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export const metadata = { title: "Patients" };

export default async function PatientsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { actor, data } = await load(async (tx, actor) => {
    const list = await listPatients(tx, actor, { q: sp.q, teamId: sp.teamId || undefined, nutritionistId: sp.nutritionistId || undefined, planId: sp.planId || undefined, phase: sp.phase || undefined, followUp: (sp.followUp as never) || undefined, limit: 300 });
    const prog = await progressForPatients(tx, list.map((p) => p.id));
    const p = await perms(tx, actor, ["patients.create", "patients.import", "duplicates.review", "journeys.manage"]);
    return { list: list.map((x) => ({ ...x, progress: prog.get(x.id)?.progress ?? 0, phase: prog.get(x.id)?.phase ?? null, dayNumber: prog.get(x.id)?.dayNumber })), p, lookups: await lookups(tx) };
  });
  const scoped = actor.role === "nutritionist";
  const thisMonth = `${todayStr().slice(0, 7)}-01`;
  const lastMonth = { from: `${addDaysStr(thisMonth, -1).slice(0, 7)}-01`, to: addDaysStr(thisMonth, -1) };
  return (
    <>
      <PageHeader
        title={scoped ? "My patients" : "Patients"}
        description={scoped ? "Only patients assigned to you are visible (enforced by row-level security)." : "Quantum Membership patients you have access to."}
        actions={<>
          {data.p["journeys.manage"] && (
            <FormDialog
              trigger={<Button variant="outline"><PhoneCall />Review calls by joining date</Button>}
              title="Review calls by joining date"
              description="Gives every active patient who joined between these dates a review call on a fixed cycle, counted from each patient's own joining date. Calls are never placed on Sundays or before onboarding, only one is open per patient at a time, and they stop when the membership ends."
              submitLabel="Set review calls"
              action={bulkReviewCallsForm}
              fields={[
                { name: "joinedFrom", label: "Joined from", type: "date", required: true, defaultValue: lastMonth.from },
                { name: "joinedTo", label: "Joined until", type: "date", required: true, defaultValue: lastMonth.to },
                { name: "everyDays", label: "How often", type: "select", required: true, defaultValue: "15", options: REVIEW_CALL_INTERVALS.map((n) => ({ value: String(n), label: `Every ${n} days` })), wide: true },
                { name: "overwrite", label: "Also change patients who already have a review cycle", type: "checkbox", wide: true, hint: "Leave unticked to keep cycles that were set individually." },
              ]}
            />
          )}
          {data.p["duplicates.review"] && <Button variant="outline" asChild><Link href="/patients/duplicates"><Copy />Duplicate reviews</Link></Button>}
          {data.p["patients.import"] && <Button variant="outline" asChild><Link href="/patients/import"><FileUp />Import CSV</Link></Button>}
          {data.p["patients.create"] && <Button asChild><Link href="/patients/new"><Plus />New patient</Link></Button>}
        </>}
      />
      <div className="mb-4 space-y-2">
        <form action="/patients" className="flex gap-2"><Input name="q" defaultValue={sp.q} placeholder="Search by name, patient ID, phone or last 4 digits…" className="max-w-md" /><Button type="submit" variant="outline">Search</Button></form>
        {!scoped && <FilterBar values={sp} lookups={data.lookups} action="/patients" show={["teamId", "nutritionistId", "planId", "phase", "followUp"]} />}
        {scoped && <FilterBar values={sp} lookups={data.lookups} action="/patients" show={["phase", "followUp"]} />}
      </div>
      <p className="mb-3 text-sm text-muted-foreground">{data.list.length} patient{data.list.length === 1 ? "" : "s"}</p>
      {data.list.length ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">{data.list.map((p) => <PatientCard key={p.id} p={p} showNutritionist={!scoped} />)}</div>
      ) : <EmptyState title="No patients found" description="Try clearing the filters." />}
    </>
  );
}
