"use client";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { setPermissionAction } from "@/actions/settings";
import type { Role } from "@/server/db";

export function PermissionMatrix({ roles, permissions, granted, locked }: { roles: { key: Role; label: string }[]; permissions: { key: string; label: string }[]; granted: Record<string, string[]>; locked: string[] }) {
  const [state, setState] = useState(granted);
  const [pending, start] = useTransition();
  function toggle(role: Role, perm: string, on: boolean) {
    start(async () => {
      const res = await setPermissionAction(role, perm, on);
      if (!res.ok) return void toast.error(res.error);
      setState((s) => ({ ...s, [role]: on ? [...(s[role] ?? []), perm] : (s[role] ?? []).filter((p) => p !== perm) }));
      toast.success(`${on ? "Granted" : "Revoked"} for ${roles.find((r) => r.key === role)?.label}`);
    });
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2 pr-4 font-medium">Permission</th>{roles.map((r) => <th key={r.key} className="px-3 py-2 text-center font-medium">{r.label}</th>)}</tr></thead>
        <tbody>
          {permissions.map((p) => (
            <tr key={p.key} className="border-b last:border-0">
              <td className="py-2 pr-4"><span className="block">{p.label}</span><code className="text-[11px] text-muted-foreground">{p.key}</code></td>
              {roles.map((r) => {
                const on = (state[r.key] ?? []).includes(p.key);
                const isLocked = r.key === "super_admin" && locked.includes(p.key);
                return <td key={r.key} className="px-3 py-2 text-center"><Switch checked={on || isLocked} disabled={pending || isLocked} onCheckedChange={(v) => toggle(r.key, p.key, v)} aria-label={`${p.label} for ${r.label}`} /></td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
