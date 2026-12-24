import { withActor } from "@/server/db";
import { withApiActor } from "@/server/api";
import { exportPatientData } from "@/server/services/patients";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withApiActor(req, async (actor) => {
    const data = await withActor(actor, (tx) => exportPatientData(tx, actor, id));
    return new Response(JSON.stringify(data, null, 2), { headers: { "Content-Type": "application/json", "Content-Disposition": `attachment; filename="${data.patient.patientCode}-data-export.json"`, "Cache-Control": "no-store" } });
  });
}
