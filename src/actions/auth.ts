"use server";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { changePassword, login, logout } from "@/server/auth/core";
import { clearSessionCookie, requestMeta, readSessionToken, setSessionCookie, getActor } from "@/server/auth/session";
import { AppError, type ActionResult } from "@/server/errors";

export async function loginAction(_: unknown, formData: FormData): Promise<ActionResult<null>> {
  const email = String(formData.get("email") ?? "");
  const password = String(formData.get("password") ?? "");
  const next = String(formData.get("next") ?? "/");
  if (!email || !password) return { ok: false, error: "Enter your email and password." };
  try {
    const { token } = await login(email, password, await requestMeta());
    await setSessionCookie(token);
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    console.error(e);
    return { ok: false, error: "Sign-in failed. Please try again." };
  }
  redirect(next.startsWith("/") && !next.startsWith("//") ? next : "/");
}

export async function logoutAction() {
  const jar = await cookies();
  await logout(readSessionToken(jar));
  await clearSessionCookie();
  redirect("/login");
}

export async function changePasswordAction(input: { current: string; next: string }): Promise<ActionResult<null>> {
  const actor = await getActor();
  if (!actor) return { ok: false, error: "Session expired." };
  try {
    await changePassword(actor.id, input.current, input.next);
    return { ok: true, data: null, message: "Password changed." };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message, fieldErrors: e.fieldErrors };
    return { ok: false, error: "Could not change password." };
  }
}
