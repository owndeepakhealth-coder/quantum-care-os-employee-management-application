import "server-only";
import { NextResponse } from "next/server";
import { getActor } from "./auth/session";
import type { Actor } from "./db";
import { AppError, pgCode } from "./errors";

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

/** Authenticated API handler with consistent error mapping and same-origin check for writes. */
export async function withApiActor(req: Request, fn: (actor: Actor) => Promise<Response>) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    const origin = req.headers.get("origin");
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    if (origin && host && new URL(origin).host !== host) return json({ error: "Cross-origin request blocked" }, 403);
  }
  const actor = await getActor();
  if (!actor) return json({ error: "Not signed in" }, 401);
  try {
    return await fn(actor);
  } catch (e) {
    if (e instanceof AppError) {
      const status = e.code === "FORBIDDEN" ? 403 : e.code === "NOT_FOUND" ? 404 : e.code === "UNAUTHENTICATED" ? 401 : e.code === "CONFLICT" ? 409 : 400;
      return json({ error: e.message, fieldErrors: e.fieldErrors }, status);
    }
    if (pgCode(e) === "42501") return json({ error: "Access denied" }, 403);
    console.error("[api]", e);
    return json({ error: "Internal error" }, 500);
  }
}
