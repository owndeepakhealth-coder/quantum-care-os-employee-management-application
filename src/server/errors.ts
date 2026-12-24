export class AppError extends Error {
  constructor(message: string, public code: "FORBIDDEN" | "NOT_FOUND" | "VALIDATION" | "CONFLICT" | "UNAUTHENTICATED" | "RATE_LIMITED" = "VALIDATION", public fieldErrors?: Record<string, string>) {
    super(message);
    this.name = "AppError";
  }
}
export const forbidden = (msg = "You do not have permission to perform this action.") => new AppError(msg, "FORBIDDEN");
export const notFound = (msg = "Record not found or you do not have access to it.") => new AppError(msg, "NOT_FOUND");
export const invalid = (msg: string, fieldErrors?: Record<string, string>) => new AppError(msg, "VALIDATION", fieldErrors);
export const conflict = (msg: string) => new AppError(msg, "CONFLICT");

export type ActionResult<T = unknown> =
  | { ok: true; data: T; message?: string }
  | { ok: false; error: string; code?: string; fieldErrors?: Record<string, string> };

/** Converts thrown errors into a serialisable result for server actions. */
export function toActionError(err: unknown): ActionResult<never> {
  if (err instanceof AppError) return { ok: false, error: err.message, code: err.code, fieldErrors: err.fieldErrors };
  // Drizzle wraps driver errors; the PostgreSQL error code lives on `cause`.
  const raw = err as { code?: string; cause?: { code?: string } };
  const pgErr = { code: raw?.code ?? raw?.cause?.code };
  if (pgErr?.code === "23505") return { ok: false, error: "This action was already recorded (duplicate prevented).", code: "CONFLICT" };
  if (pgErr?.code === "23514") return { ok: false, error: "The request would violate a safety rule (e.g. insufficient balance).", code: "CONFLICT" };
  if (pgErr?.code === "42501") return { ok: false, error: "Access denied by data protection policy.", code: "FORBIDDEN" };
  console.error("[action] unexpected error", err);
  return { ok: false, error: "Something went wrong. The error has been logged.", code: "INTERNAL" };
}

export function pgCode(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code ?? e?.cause?.code;
}
