import "server-only";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { resolveSession } from "./core";
import type { Actor } from "../db";

/** `__Host-` cookies require HTTPS; plain-http deployments use the unprefixed name. */
export const SECURE_SESSION_COOKIE = "__Host-qc_session";
export const PLAIN_SESSION_COOKIE = "qc_session";

type CookieJar = Awaited<ReturnType<typeof cookies>>;

export function readSessionToken(jar: CookieJar): string | undefined {
  return jar.get(SECURE_SESSION_COOKIE)?.value ?? jar.get(PLAIN_SESSION_COOKIE)?.value;
}

/**
 * Whether the current request arrived over HTTPS (directly or via a TLS-terminating
 * proxy). A `Secure` cookie set on a plain-http page is silently dropped by browsers,
 * which made sign-in appear to "do nothing" — so the cookie follows the real protocol.
 */
export async function requestProtocol(): Promise<{ secure: boolean; host: string }> {
  const h = await headers();
  const proto = (h.get("x-forwarded-proto") ?? "").split(",")[0].trim().toLowerCase();
  const host = (h.get("x-forwarded-host") ?? h.get("host") ?? "").split(",")[0].trim();
  if (proto) return { secure: proto === "https", host };
  return { secure: (process.env.APP_URL ?? "").startsWith("https://"), host };
}

export async function setSessionCookie(token: string) {
  const jar = await cookies();
  const { secure } = await requestProtocol();
  const name = secure ? SECURE_SESSION_COOKIE : PLAIN_SESSION_COOKIE;
  jar.set(name, token, { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge: 7 * 24 * 3600 });
  // Remove a stale cookie of the other kind so the new session is always the one read.
  const other = secure ? PLAIN_SESSION_COOKIE : SECURE_SESSION_COOKIE;
  if (jar.get(other)) jar.delete(other);
}

export async function clearSessionCookie() {
  const jar = await cookies();
  jar.delete(SECURE_SESSION_COOKIE);
  jar.delete(PLAIN_SESSION_COOKIE);
}

export async function requestMeta() {
  const h = await headers();
  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || null;
  return { ip, userAgent: h.get("user-agent") };
}

/** Current signed-in staff member (memoised per request). */
export const getActor = cache(async (): Promise<(Actor & { mustChangePassword: boolean }) | null> => {
  const jar = await cookies();
  const actor = await resolveSession(readSessionToken(jar));
  if (!actor) return null;
  const meta = await requestMeta();
  return { ...actor, ...meta };
});

export async function requireActor(): Promise<Actor & { mustChangePassword: boolean }> {
  const actor = await getActor();
  if (!actor) redirect("/login");
  return actor;
}
