import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { db, type Actor } from "../db";
import { employees, sessions, users } from "../db/schema";
import { hashPassword, randomToken, sha256Hex, verifyPassword } from "../crypto";
import { AppError } from "../errors";
import { auditLogs } from "../db/schema";

export const SESSION_IDLE_HOURS = 12;
export const SESSION_ABSOLUTE_DAYS = 7;
export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 15;
let dummyHash: string | null = null;

async function writeAuthAudit(userId: string | null, role: string | null, action: string, summary: string, ip?: string | null, ua?: string | null) {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.role', 'system', true)`);
    await tx.insert(auditLogs).values({ actorId: userId, actorRole: role ?? "anonymous", action, entityType: "auth", entityId: userId, summary, ip: ip ?? null, userAgent: ua?.slice(0, 300) ?? null });
  });
}

function lockedMessage(until: Date, now: Date) {
  const minutes = Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 60000));
  return `Too many failed attempts. This account is locked — try again in ${minutes} minute${minutes === 1 ? "" : "s"}, or ask your administrator to unlock it (Team Management → Employees).`;
}

export async function login(email: string, password: string, meta: { ip?: string | null; userAgent?: string | null } = {}, now = new Date()) {
  const normalized = email.trim().toLowerCase();
  const [user] = await db.select().from(users).where(sql`lower(${users.email}) = ${normalized}`);
  if (!user) {
    dummyHash ??= await hashPassword("timing-equaliser");
    await verifyPassword(password, dummyHash);
    await writeAuthAudit(null, null, "auth.login_failed", `Failed login for ${normalized.replace(/(.{2}).*@/, "$1***@")}`, meta.ip, meta.userAgent);
    throw new AppError("Invalid email or password.", "UNAUTHENTICATED");
  }
  if (user.lockedUntil && user.lockedUntil > now) {
    throw new AppError(lockedMessage(user.lockedUntil, now), "RATE_LIMITED");
  }
  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) {
    const failed = user.failedLoginCount + 1;
    const lock = failed >= MAX_FAILED_LOGINS;
    const until = new Date(now.getTime() + LOCK_MINUTES * 60000);
    await db.update(users).set({ failedLoginCount: lock ? 0 : failed, lockedUntil: lock ? until : null }).where(eq(users.id, user.id));
    await writeAuthAudit(user.id, user.role, lock ? "auth.locked" : "auth.login_failed", lock ? "Account locked after repeated failures" : "Failed login", meta.ip, meta.userAgent);
    throw new AppError(lock ? lockedMessage(until, now) : "Invalid email or password.", lock ? "RATE_LIMITED" : "UNAUTHENTICATED");
  }
  // Only reveal "deactivated" after a correct password, so account existence can't be probed.
  if (!user.isActive) {
    await writeAuthAudit(user.id, user.role, "auth.login_inactive", "Sign-in attempt on a deactivated account", meta.ip, meta.userAgent);
    throw new AppError("This account has been deactivated. Please contact your administrator.", "FORBIDDEN");
  }
  const token = randomToken(32);
  await db.insert(sessions).values({
    id: sha256Hex(token),
    userId: user.id,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + SESSION_IDLE_HOURS * 3600_000),
    ip: meta.ip ?? null,
    userAgent: meta.userAgent?.slice(0, 300) ?? null,
  });
  await db.update(users).set({ failedLoginCount: 0, lockedUntil: null, lastLoginAt: now }).where(eq(users.id, user.id));
  await writeAuthAudit(user.id, user.role, "auth.login", "Signed in", meta.ip, meta.userAgent);
  return { token, user };
}

export async function resolveSession(token: string | undefined | null, now = new Date()): Promise<(Actor & { mustChangePassword: boolean }) | null> {
  if (!token) return null;
  const id = sha256Hex(token);
  const rows = await db
    .select({ s: sessions, u: users, e: employees })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .leftJoin(employees, eq(employees.userId, users.id))
    .where(and(eq(sessions.id, id), isNull(sessions.revokedAt), gt(sessions.expiresAt, now)));
  const row = rows[0];
  if (!row || !row.u.isActive) return null;
  const absoluteLimit = new Date(row.s.createdAt.getTime() + SESSION_ABSOLUTE_DAYS * 86400_000);
  if (absoluteLimit < now) return null;
  if (now.getTime() - row.s.lastSeenAt.getTime() > 5 * 60_000) {
    const nextExpiry = new Date(Math.min(now.getTime() + SESSION_IDLE_HOURS * 3600_000, absoluteLimit.getTime()));
    await db.update(sessions).set({ lastSeenAt: now, expiresAt: nextExpiry }).where(eq(sessions.id, id));
  }
  return {
    id: row.u.id,
    role: row.u.role,
    name: row.u.fullName,
    email: row.u.email,
    teamId: row.e?.teamId ?? null,
    isClinician: row.e?.isClinician ?? false,
    isOperationsLead: row.e?.isOperationsLead ?? false,
    mustChangePassword: row.u.mustChangePassword,
  };
}

export async function logout(token: string | undefined | null) {
  if (!token) return;
  await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, sha256Hex(token)));
}

export async function changePassword(userId: string, current: string, next: string) {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw new AppError("User not found", "NOT_FOUND");
  if (!(await verifyPassword(current, user.passwordHash))) throw new AppError("Current password is incorrect.", "VALIDATION", { current: "Incorrect password" });
  validatePasswordStrength(next);
  await db.update(users).set({ passwordHash: await hashPassword(next), mustChangePassword: false, updatedAt: new Date() }).where(eq(users.id, userId));
  await writeAuthAudit(userId, user.role, "auth.password_changed", "Password changed");
}

export function validatePasswordStrength(pw: string) {
  if (pw.length < 10 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) {
    throw new AppError("Password must be at least 10 characters and include letters and numbers.", "VALIDATION", { next: "Too weak" });
  }
}
