import { withActor } from "@/server/db";
import { json, withApiActor } from "@/server/api";
import { uploadDocument } from "@/server/services/documents";

export async function POST(req: Request) {
  return withApiActor(req, async (actor) => {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return json({ error: "No file uploaded" }, 400);
    const data = Buffer.from(await file.arrayBuffer());
    const doc = await withActor(actor, (tx) =>
      uploadDocument(tx, actor, { patientId: String(form.get("patientId") ?? ""), taskId: (form.get("taskId") as string) || null, category: String(form.get("category") ?? "other"), fileName: file.name, data }),
    );
    return json({ id: doc.id, fileName: doc.fileName }, 201);
  });
}
