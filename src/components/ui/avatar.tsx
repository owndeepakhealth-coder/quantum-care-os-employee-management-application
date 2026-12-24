import * as React from "react";
import { cn } from "@/lib/utils";

function initials(name: string) {
  return name
    .replace(/^(dr\.?|mr\.?|ms\.?|mrs\.?)\s+/i, "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");
}

function Avatar({ name, className }: { name: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("bg-accent text-accent-foreground inline-flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold", className)}
    >
      {initials(name) || "?"}
    </span>
  );
}

export { Avatar, initials };
