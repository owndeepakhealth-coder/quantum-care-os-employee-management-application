import { withSystem } from "@/server/db";
import { icsFeed } from "@/server/services/calendar";

/** Private ICS subscription feed (token in URL). Contains task type + patient ID only. */
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const body = await withSystem((tx) => icsFeed(tx, token.replace(/\.ics$/, "")));
  if (!body) return new Response("Not found", { status: 404 });
  return new Response(body, { headers: { "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "private, max-age=300" } });
}
