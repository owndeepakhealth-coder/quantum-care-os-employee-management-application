"use client";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { BellRing, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useAction } from "@/hooks/use-action";
import { savePreferencesAction } from "@/actions/misc";

type Prefs = { push: boolean; email: boolean; whatsapp: boolean; remind24h: boolean; remind1h: boolean; remindAtTime: boolean; quietHoursStart: string | null; quietHoursEnd: string | null };

function urlBase64ToUint8Array(base64: string) {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

export function PushEnable({ configured }: { configured: boolean }) {
  const [state, setState] = useState<"unknown" | "unsupported" | "denied" | "enabled" | "available">("unknown");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    const detect = async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) return "unsupported" as const;
      if (Notification.permission === "denied") return "denied" as const;
      const reg = await navigator.serviceWorker.getRegistration("/sw.js");
      return (await reg?.pushManager.getSubscription()) ? ("enabled" as const) : ("available" as const);
    };
    detect().then((s) => alive && setState(s));
    return () => { alive = false; };
  }, []);
  async function enable() {
    setBusy(true);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") { setState("denied"); return; }
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const { publicKey } = await (await fetch("/api/push/subscribe")).json();
      if (!publicKey) { toast.error("Browser push is not configured on the server (VAPID keys missing)."); return; }
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
      const r = await fetch("/api/push/subscribe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sub.toJSON()) });
      if (!r.ok) throw new Error((await r.json()).error);
      setState("enabled");
      toast.success("Browser notifications enabled on this device");
    } catch (e) {
      toast.error(`Could not enable push: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }
  async function disable() {
    const reg = await navigator.serviceWorker.getRegistration("/sw.js");
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await fetch("/api/push/subscribe", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) });
      await sub.unsubscribe();
    }
    setState("available");
    toast.success("Browser notifications disabled on this device");
  }
  if (!configured) return <Alert variant="info"><AlertDescription>Browser push is not configured on this server yet (an administrator must set VAPID keys). In-app notifications always work.</AlertDescription></Alert>;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border p-3 text-sm">
      <BellRing className="size-5 text-muted-foreground" />
      <div className="flex-1"><p className="font-medium">Browser push on this device</p><p className="text-xs text-muted-foreground">Previews never include patient names or clinical details.</p></div>
      {state === "enabled" ? <Button size="sm" variant="outline" onClick={disable}>Disable</Button> : state === "available" || state === "unknown" ? <Button size="sm" onClick={enable} disabled={busy}>{busy && <Loader2 className="animate-spin" />}Enable</Button> : <span className="text-xs text-muted-foreground">{state === "denied" ? "Blocked in browser settings" : "Not supported in this browser"}</span>}
    </div>
  );
}

export function PreferencesForm({ prefs, emailConfigured }: { prefs: Prefs; emailConfigured: boolean }) {
  const [p, setP] = useState(prefs);
  const { run, pending } = useAction(savePreferencesAction);
  const row = (k: keyof Prefs, label: string, hint?: string, disabled?: boolean) => (
    <div className="flex items-center justify-between gap-4 py-2">
      <Label htmlFor={`p-${k}`} className="flex-col items-start gap-0.5"><span>{label}</span>{hint && <span className="text-xs font-normal text-muted-foreground">{hint}</span>}</Label>
      <Switch id={`p-${k}`} checked={Boolean(p[k])} disabled={disabled} onCheckedChange={(v) => setP((s) => ({ ...s, [k]: v }))} />
    </div>
  );
  return (
    <form onSubmit={(e) => { e.preventDefault(); run(p as never); }} className="space-y-6">
      <div className="divide-y">
        <p className="pb-2 text-sm font-medium">Channels</p>
        {row("push", "Browser push", "Requires enabling on each device")}
        {row("email", "Email", emailConfigured ? "Sent to your work email" : "SMTP not configured on this server — deliveries will be logged as skipped")}
        {row("whatsapp", "WhatsApp (integration placeholder — not live)", "Reserved for the future WhatsApp Business API integration")}
      </div>
      <div className="divide-y">
        <p className="pb-2 text-sm font-medium">Reminder timing</p>
        {row("remind24h", "24 hours before", "When the task is scheduled more than a day ahead")}
        {row("remind1h", "1 hour before")}
        {row("remindAtTime", "At the scheduled time")}
        <div className="py-2 text-xs text-muted-foreground">Overdue alerts and escalations are mandatory and cannot be switched off.</div>
      </div>
      <div className="grid max-w-sm grid-cols-2 gap-3">
        <div className="space-y-1.5"><Label htmlFor="qs">Quiet hours start</Label><Input id="qs" type="time" value={p.quietHoursStart ?? ""} onChange={(e) => setP((s) => ({ ...s, quietHoursStart: e.target.value || null }))} /></div>
        <div className="space-y-1.5"><Label htmlFor="qe">Quiet hours end</Label><Input id="qe" type="time" value={p.quietHoursEnd ?? ""} onChange={(e) => setP((s) => ({ ...s, quietHoursEnd: e.target.value || null }))} /></div>
        <p className="col-span-2 text-xs text-muted-foreground">Push/email are deferred until quiet hours end (urgent items excepted). In-app notifications are always created.</p>
      </div>
      <Button type="submit" disabled={pending}>{pending && <Loader2 className="animate-spin" />}Save preferences</Button>
    </form>
  );
}
