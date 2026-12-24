import { withActor } from "@/server/db";
import { withApiActor } from "@/server/api";
import { readDocument } from "@/server/services/documents";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withApiActor(req, async (actor) => {
    const { doc, data } = await withActor(actor, (tx) => readDocument(tx, actor, id));
    return new Response(new Uint8Array(data), {
      headers: {
        "Content-Type": doc.mimeType,
        "Content-Disposition": `attachment; filename="${doc.fileName.replace(/"/g, "")}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
}
