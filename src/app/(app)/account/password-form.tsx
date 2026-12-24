"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { changePasswordAction } from "@/actions/auth";
import { useAction } from "@/hooks/use-action";

export function PasswordForm({ force }: { force: boolean }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const router = useRouter();
  const { run, pending, fieldErrors } = useAction(changePasswordAction, { onSuccess: () => { setCurrent(""); setNext(""); setConfirm(""); if (force) router.push("/"); } });
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (next === confirm) run({ current, next }); }} className="grid max-w-sm gap-3">
      <div className="space-y-1.5"><Label htmlFor="cur">Current password</Label><Input id="cur" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />{fieldErrors.current && <p className="text-xs text-destructive">{fieldErrors.current}</p>}</div>
      <div className="space-y-1.5"><Label htmlFor="new">New password</Label><Input id="new" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={10} /><p className="text-xs text-muted-foreground">At least 10 characters with letters and numbers.</p></div>
      <div className="space-y-1.5"><Label htmlFor="conf">Confirm new password</Label><Input id="conf" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />{confirm && next !== confirm && <p className="text-xs text-destructive">Passwords do not match</p>}</div>
      <Button type="submit" disabled={pending || next !== confirm}>{pending && <Loader2 className="animate-spin" />}Change password</Button>
    </form>
  );
}
