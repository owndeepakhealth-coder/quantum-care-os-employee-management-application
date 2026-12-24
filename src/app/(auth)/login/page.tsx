import { redirect } from "next/navigation";
import { getActor, requestProtocol } from "@/server/auth/session";
import { LOCK_MINUTES, MAX_FAILED_LOGINS } from "@/server/auth/core";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { LoginForm } from "./login-form";
import { HeartPulse, ShieldAlert, ShieldCheck } from "lucide-react";

export const metadata = { title: "Sign in" };

const DEMO = [
  ["Super Admin (Founder)", "founder@quantumcare.demo"],
  ["Team Leader", "ananya.rao@quantumcare.demo"],
  ["Nutritionist / PSM", "priya.sharma@quantumcare.demo"],
  ["Operations Executive", "meera.joshi@quantumcare.demo"],
];

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  if (await getActor()) redirect("/");
  const { next } = await searchParams;
  const demo = process.env.DEMO_MODE === "true";
  const { secure, host } = await requestProtocol();
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
  const insecure = !secure && !local;
  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="relative hidden flex-col justify-between overflow-hidden bg-sidebar p-10 text-sidebar-foreground lg:flex">
        <div className="absolute -top-24 -right-24 size-96 rounded-full bg-success/20 blur-3xl" aria-hidden />
        <div className="absolute bottom-0 left-0 size-80 rounded-full bg-info/10 blur-3xl" aria-hidden />
        <div className="relative flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-xl bg-success text-white"><HeartPulse className="size-5" /></span>
          <div>
            <p className="font-heading text-lg font-semibold text-white">Quantum Care OS</p>
            <p className="text-sm text-sidebar-muted">Dr Deepak&apos;s Holistic Diabetes Care &amp; Research Centre</p>
          </div>
        </div>
        <div className="relative max-w-md space-y-4">
          <h1 className="font-heading text-3xl font-semibold leading-tight text-white">No Quantum Membership patient gets forgotten.</h1>
          <p className="text-sidebar-muted">Structured 90-day journeys, automatic reminders, visible accountability and fair recognition for every member of the care team.</p>
        </div>
        <p className="relative flex items-center gap-2 text-xs text-sidebar-muted"><ShieldCheck className="size-4" /> Internal staff system · access is logged · contains confidential health information</p>
      </div>
      <div className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-6 fade-in">
          <div className="space-y-1">
            <div className="mb-6 flex items-center gap-2 lg:hidden">
              <span className="flex size-9 items-center justify-center rounded-xl bg-primary text-primary-foreground"><HeartPulse className="size-5" /></span>
              <span className="font-heading font-semibold">Quantum Care OS</span>
            </div>
            <h2 className="font-heading text-2xl font-semibold">Sign in</h2>
            <p className="text-sm text-muted-foreground">Use your work account. Sessions expire after 12 hours of inactivity.</p>
          </div>
          {insecure && (
            <Alert variant="warning">
              <ShieldAlert />
              <AlertTitle>This connection is not secure</AlertTitle>
              <AlertDescription>The site is being opened over http://, so passwords and patient information are not encrypted in transit. Ask your administrator to switch it to https:// before using it with real data.</AlertDescription>
            </Alert>
          )}
          <LoginForm next={next ?? "/"} />
          <div className="space-y-1 text-xs text-muted-foreground">
            <p>This system is for clinic staff only — patients do not have accounts here.</p>
            <p>After {MAX_FAILED_LOGINS} wrong passwords an account is locked for {LOCK_MINUTES} minutes. A Super Admin can unlock it or issue a temporary password from Team management → Employees.</p>
          </div>
          {demo && (
            <div className="rounded-lg border border-dashed p-3 text-xs">
              <p className="mb-2 font-medium">Demo mode — fictional accounts (password <code className="rounded bg-muted px-1">Demo@2026care</code>)</p>
              <ul className="space-y-1 text-muted-foreground">
                {DEMO.map(([role, email]) => (
                  <li key={email} className="flex justify-between gap-2"><span>{role}</span><code>{email}</code></li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
