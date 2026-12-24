import { json } from "@/server/api";
import { runTick } from "@/server/jobs/scheduler";
import { safeEqual } from "@/server/crypto";

export const maxDuration = 60;

/** Scheduler entry point for platform cron (e.g. Vercel Cron, every minute). Requires CRON_SECRET. */
async function handle(req: Request) {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get("authorization") ?? "";
  if (!secret || !safeEqual(auth, `Bearer ${secret}`)) return json({ error: "Unauthorized" }, 401);
  const result = await runTick(new Date());
  return json({ ok: true, result });
}
export const GET = handle;
export const POST = handle;
