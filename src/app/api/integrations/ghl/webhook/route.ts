import { json } from "@/server/api";
import { handleGhlWebhook, verifySignature } from "@/server/services/integrations/ghl";

/**
 * GoHighLevel → Quantum Care OS enrollment webhook.
 * See docs/INTEGRATIONS.md for payload, signing and retry semantics.
 */
export async function POST(req: Request) {
  const raw = await req.text();
  if (raw.length > 256 * 1024) return json({ error: "Payload too large" }, 413);
  const sig = verifySignature(raw, req.headers);
  if (!sig.ok) return json({ error: "Unauthorized", reason: sig.reason }, 401);
  const res = await handleGhlWebhook(raw);
  return json(res.body, res.httpStatus);
}
