import { load } from "@/server/page";
import { requirePermission } from "@/server/auth/permissions";
import { PageHeader } from "@/components/common";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ImportClient } from "./import-client";
import { CSV_COLUMNS } from "@/server/services/imports";

export const metadata = { title: "Import patients" };

export default async function ImportPage() {
  await load((tx, actor) => requirePermission(tx, actor, "patients.import"));
  return (
    <>
      <PageHeader title="Import patients from CSV" description="Each row is validated first. New patients get a journey, assignment and reminders exactly like manual registration. Possible duplicates are routed to duplicate review instead of being created." />
      <Card><CardHeader><CardTitle>CSV file</CardTitle><CardDescription>Columns: {CSV_COLUMNS.join(", ")}. Required: full_name, phone, plan_code, enrollment_date, start_date (YYYY-MM-DD). Goals separated by semicolons. Up to 500 rows.</CardDescription></CardHeader><CardContent><ImportClient /></CardContent></Card>
    </>
  );
}
