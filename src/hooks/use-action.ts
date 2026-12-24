"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { ActionResult } from "@/server/errors";

/** Runs a server action, shows a toast, refreshes server data and exposes field errors. */
export function useAction<A extends unknown[], T>(action: (...args: A) => Promise<ActionResult<T>>, opts: { success?: string | ((data: T) => string); onSuccess?: (data: T) => void; refresh?: boolean } = {}) {
  const [pending, startTransition] = useTransition();
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const run = (...args: A) =>
    new Promise<ActionResult<T>>((resolve) => {
      startTransition(async () => {
        const res = await action(...args);
        if (res.ok) {
          setFieldErrors({});
          setError(null);
          const msg = typeof opts.success === "function" ? opts.success(res.data) : (opts.success ?? res.message);
          if (msg) toast.success(msg);
          opts.onSuccess?.(res.data);
          if (opts.refresh !== false) router.refresh();
        } else {
          setFieldErrors(res.fieldErrors ?? {});
          setError(res.error);
          toast.error(res.error);
        }
        resolve(res);
      });
    });
  return { run, pending, fieldErrors, error, setFieldErrors };
}
