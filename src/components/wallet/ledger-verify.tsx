"use client";
import { useState } from "react";
import { Loader2, ShieldCheck, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAction } from "@/hooks/use-action";
import { verifyLedgerAction } from "@/actions/misc";

export function LedgerVerify() {
  const [res, setRes] = useState<{ ok: boolean; wallets: number; entries: number; problems: string[] } | null>(null);
  const { run, pending } = useAction(verifyLedgerAction, { onSuccess: (d) => setRes(d), refresh: false });
  return (
    <div className="space-y-2 text-sm">
      <Button variant="outline" onClick={() => run()} disabled={pending}>{pending && <Loader2 className="animate-spin" />}Verify ledger</Button>
      {res && (res.ok ? <p className="flex items-center gap-1 text-success"><ShieldCheck className="size-4" />Intact: {res.entries} entries, {res.wallets} wallets</p> : <div className="text-destructive"><p className="flex items-center gap-1"><ShieldAlert className="size-4" />{res.problems.length} problem(s)</p><ul className="list-disc pl-5 text-xs">{res.problems.slice(0, 10).map((p) => <li key={p}>{p}</li>)}</ul></div>)}
    </div>
  );
}
