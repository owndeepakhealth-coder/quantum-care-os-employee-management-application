import { sql } from "drizzle-orm";
import { db } from "@/server/db";
import { json } from "@/server/api";

export async function GET() {
  try {
    await db.execute(sql`select 1`);
    return json({ status: "ok", time: new Date().toISOString() });
  } catch {
    return json({ status: "degraded", db: "unreachable" }, 503);
  }
}
