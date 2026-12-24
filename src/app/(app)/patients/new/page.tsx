import { load, perms } from "@/server/page";
import { lookups } from "@/server/services/lookups";
import { requirePermission } from "@/server/auth/permissions";
import { PageHeader } from "@/components/common";
import { PatientForm } from "./patient-form";
import { todayStr } from "@/lib/time";

export const metadata = { title: "New patient" };

export default async function NewPatientPage() {
  const { data } = await load(async (tx, actor) => {
    await requirePermission(tx, actor, "patients.create");
    const lk = await lookups(tx);
    const p = await perms(tx, actor, ["clinical.record"]);
    return { plans: lk.plans.filter((x) => x.isActive), nutritionists: lk.nutritionists, canClinical: p["clinical.record"] };
  });
  return (
    <>
      <PageHeader title="Register Quantum Membership patient" description="Creates the patient profile, assigns a nutritionist, generates the personalised journey, schedules follow-ups and reminders, and starts onboarding SLA tracking." />
      <PatientForm plans={data.plans} nutritionists={data.nutritionists} canClinical={data.canClinical} today={todayStr()} />
    </>
  );
}
