import { z } from "zod";
import { withActor } from "@/server/db";
import { json, withApiActor } from "@/server/api";
import { removePushSubscription, savePushSubscription } from "@/server/services/notifications";

const schema = z.object({ endpoint: z.string().url(), keys: z.object({ p256dh: z.string().min(10), auth: z.string().min(5) }) });

export async function GET() {
  return json({ publicKey: process.env.VAPID_PUBLIC_KEY || null });
}

export async function POST(req: Request) {
  return withApiActor(req, async (actor) => {
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return json({ error: "Invalid subscription" }, 400);
    await withActor(actor, (tx) => savePushSubscription(tx, actor, { endpoint: parsed.data.endpoint, p256dh: parsed.data.keys.p256dh, auth: parsed.data.keys.auth, userAgent: req.headers.get("user-agent") }));
    return json({ ok: true });
  });
}

export async function DELETE(req: Request) {
  return withApiActor(req, async (actor) => {
    const { endpoint } = await req.json();
    await withActor(actor, (tx) => removePushSubscription(tx, actor, String(endpoint ?? "")));
    return json({ ok: true });
  });
}
