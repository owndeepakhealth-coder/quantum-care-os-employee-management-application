import * as React from "react";
import { cn } from "@/lib/utils";

/** Native checkbox styled to match shadcn – submits with FormData. */
function Checkbox({ className, ...props }: Omit<React.ComponentProps<"input">, "type">) {
  return (
    <input
      type="checkbox"
      data-slot="checkbox"
      className={cn("border-input accent-[var(--success)] size-4 shrink-0 cursor-pointer rounded-[4px] border shadow-xs disabled:cursor-not-allowed disabled:opacity-50", className)}
      {...props}
    />
  );
}

export { Checkbox };
