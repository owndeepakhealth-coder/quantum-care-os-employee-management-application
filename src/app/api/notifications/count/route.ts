import { withActor } from "@/server/db";
import { json, withApiActor } from "@/server/api";
import { unreadCount } from "@/server/services/notifications";

export async function GET(req: Request) {
  return withApiActor(req, async (actor) => json({ unread: await withActor(actor, (tx) => unreadCount(tx, actor)) }));
}
