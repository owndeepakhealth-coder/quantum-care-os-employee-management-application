import Link from "next/link";
import { desc, eq, ilike, or, sql } from "drizzle-orm";
import { load, perms } from "@/server/page";
import { getSettings } from "@/server/settings";
import { listRulesWithVersions } from "@/server/services/rewards";
import { listTemplates } from "@/server/services/config";
import { expandMilestones } from "@/server/services/journeys";
import { taskTypeList } from "@/server/services/tasks";
import { lookups } from "@/server/services/lookups";
import { recentJobRuns } from "@/server/jobs/scheduler";
import { asSystem } from "@/server/db";
import { auditLogs, clinicalAlertThresholds, escalationRules, membershipPlans, notificationDeliveries, notifications, users, webhookEvents } from "@/server/db/schema";
import { PERMISSIONS, LOCKED_SUPER_ADMIN, loadPermissions } from "@/server/auth/permissions";
import { emailConfigured, pushConfigured } from "@/server/channels";
import { PageHeader, StatusBadge, TabLinks, KeyValue } from "@/components/common";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FormDialog, ActionButton, type Field } from "@/components/form-dialog";
import { PermissionMatrix } from "@/components/settings/permission-matrix";
import { TemplateEditor } from "@/components/settings/template-editor";
import { clinicalSettingsForm, createTemplateForm, escalationRuleForm, fraudSettingsForm, integrationSettingsForm, orgSettingsForm, planForm, publishTemplateAction, reminderSettingsForm, retryWebhookAction, rewardSettingsForm, ruleVersionForm, runTickAction, taskTypeForm, thresholdForm, thresholdStatusForm } from "@/actions/settings";
import { fmtDateTime, fmtRelative, todayStr } from "@/lib/time";
import { ROLE_LABELS, rupees, titleCase } from "@/lib/format";
import { METRIC_META } from "@/server/services/health";
import { AlertTriangle, Bell, Plus, Settings2 } from "lucide-react";
import type { Role } from "@/server/db";

export const metadata = { title: "Settings" };

const DAYS = [["1", "Mon"], ["2", "Tue"], ["3", "Wed"], ["4", "Thu"], ["5", "Fri"], ["6", "Sat"], ["0", "Sun"]].map(([value, label]) => ({ value, label }));
const SEVERITY = ["low", "medium", "high", "critical"].map((x) => ({ value: x, label: titleCase(x) }));

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ tab?: string; q?: string }> }) {
  const sp = await searchParams;
  const { actor, data } = await load(async (tx, actor) => {
    const p = await perms(tx, actor, ["settings.manage", "audit.view", "integrations.manage"]);
    if (!p["settings.manage"]) return { p };
    const tab = sp.tab ?? "general";
    const out: Record<string, unknown> = {};
    out.settings = await getSettings(tx);
    if (tab === "rules") out.rules = await listRulesWithVersions(tx);
    if (tab === "journeys" || tab === "plans") out.templates = await listTemplates(tx);
    if (tab === "tasktypes" || tab === "rules" || tab === "journeys") out.taskTypes = await taskTypeList(tx);
    if (tab === "escalations") out.escalationRules = await tx.select().from(escalationRules).orderBy(escalationRules.name);
    if (tab === "clinical") out.thresholds = await tx.select().from(clinicalAlertThresholds).orderBy(desc(clinicalAlertThresholds.createdAt));
    if (tab === "plans") out.plans = await tx.select().from(membershipPlans).orderBy(membershipPlans.durationMonths);
    if (tab === "roles") out.perms = Object.fromEntries([...(await loadPermissions(tx)).entries()].map(([k, v]) => [k, [...v]]));
    if (tab === "integrations") {
      out.webhooks = await asSystem(tx, () => tx.select({ id: webhookEvents.id, eventId: webhookEvents.eventId, eventType: webhookEvents.eventType, status: webhookEvents.status, attempts: webhookEvents.attempts, error: webhookEvents.error, receivedAt: webhookEvents.receivedAt, patientId: webhookEvents.patientId }).from(webhookEvents).orderBy(desc(webhookEvents.receivedAt)).limit(30));
      out.jobs = await recentJobRuns(24);
      out.deliveries = await asSystem(tx, () => tx.select({ d: notificationDeliveries, category: notifications.category, user: users.fullName }).from(notificationDeliveries).innerJoin(notifications, eq(notifications.id, notificationDeliveries.notificationId)).innerJoin(users, eq(users.id, notifications.userId)).orderBy(desc(notificationDeliveries.createdAt)).limit(30));
    }
    if (tab === "audit" && p["audit.view"]) {
      out.audit = await tx.select({ a: auditLogs, actorName: users.fullName }).from(auditLogs).leftJoin(users, eq(users.id, auditLogs.actorId))
        .where(sp.q ? or(ilike(auditLogs.action, `%${sp.q}%`), ilike(auditLogs.summary, `%${sp.q}%`), ilike(auditLogs.entityType, `%${sp.q}%`)) : undefined).orderBy(desc(auditLogs.id)).limit(250);
      out.auditCount = (await tx.select({ c: sql<number>`count(*)::int` }).from(auditLogs))[0].c;
    }
    out.lookups = await lookups(tx);
    return { p, tab, out };
  });

  if (!data.p["settings.manage"]) {
    return (
      <>
        <PageHeader title="Settings" description="Personal settings. Organisation configuration is managed by the Super Admin." />
        <div className="grid gap-4 md:grid-cols-2">
          <Card><CardHeader><CardTitle className="flex items-center gap-2"><Bell className="size-4" />Notifications</CardTitle><CardDescription>Channels, reminder timing, quiet hours and browser push.</CardDescription></CardHeader><CardContent><Button asChild variant="outline"><Link href="/notifications?tab=preferences">Open preferences</Link></Button></CardContent></Card>
          <Card><CardHeader><CardTitle className="flex items-center gap-2"><Settings2 className="size-4" />Account &amp; security</CardTitle><CardDescription>Password, leave requests and your permissions.</CardDescription></CardHeader><CardContent><Button asChild variant="outline"><Link href="/account">Open account</Link></Button></CardContent></Card>
        </div>
      </>
    );
  }
  const tab = data.tab!;
  const out = data.out!;
  const st = out.settings as Awaited<ReturnType<typeof getSettings>>;
  const taskTypeOpts = ((out.taskTypes ?? []) as Awaited<ReturnType<typeof taskTypeList>>).map((t) => ({ value: t.code, label: t.name }));
  const tabs: [string, string][] = [["general", "Organisation & SLAs"], ["rewards", "Reward economics"], ["rules", "Reward rules"], ["journeys", "Journey templates"], ["tasktypes", "Task types"], ["escalations", "Escalation rules"], ["clinical", "Clinical thresholds"], ["plans", "Memberships"], ["roles", "Roles & permissions"], ["integrations", "Integrations & jobs"], ["audit", "Audit log"]];

  return (
    <>
      <PageHeader title="Settings" description="Configure the system without code changes. Reward rules and journey templates are versioned — edits never rewrite historical records. Every change is written to the audit log." />
      <TabLinks active={tab} base="/settings" tabs={tabs} />

      {tab === "general" && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader className="flex flex-row items-start justify-between"><div><CardTitle>Organisation</CardTitle><CardDescription>Time zone: {st.org.timezone} (all scheduling)</CardDescription></div>
              <FormDialog trigger={<Button size="sm" variant="outline">Edit</Button>} title="Organisation & working hours" action={orgSettingsForm} fields={[
                { name: "name", label: "Organisation name", wide: true, defaultValue: st.org.name },
                { name: "days", label: "Working days", type: "multicheck", wide: true, options: DAYS, defaultValue: st.org.workingHours.days.map(String), hint: "No task, reminder or escalation is ever scheduled on a day that is not ticked (Sunday is off by default). Open tasks already on a day you untick move to the next working day automatically." },
                { name: "start", label: "Working hours start (HH:mm)", defaultValue: st.org.workingHours.start }, { name: "end", label: "Working hours end (HH:mm)", defaultValue: st.org.workingHours.end },
                { name: "noRecentContactDays", label: "'No recent contact' after (days)", type: "number", defaultValue: String(st.org.noRecentContactDays) },
                { name: "renewalWindowDays", label: "Renewal alert window (days)", type: "number", defaultValue: String(st.org.renewalWindowDays) },
              ]} />
            </CardHeader>
            <CardContent><KeyValue items={[["Name", st.org.name], ["Working days", st.org.workingHours.days.map((d) => DAYS.find((x) => x.value === String(d))?.label).join(", ")], ["Working hours", `${st.org.workingHours.start} – ${st.org.workingHours.end}`], ["No recent contact", `${st.org.noRecentContactDays} days`], ["Renewal window", `${st.org.renewalWindowDays} days`], ["Non-working days", "No tasks are scheduled on them — every task moves to the next working day"]]} /></CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row items-start justify-between"><div><CardTitle>Reminders &amp; SLAs</CardTitle><CardDescription>Server-side; works even when staff are signed out</CardDescription></div>
              <FormDialog wide trigger={<Button size="sm" variant="outline">Edit</Button>} title="Reminders & SLAs" action={reminderSettingsForm} fields={[
                { name: "before24h", label: "Reminder 24 hours before (when applicable)", type: "checkbox", defaultValue: st.reminders.before24h },
                { name: "before1h", label: "Reminder 1 hour before", type: "checkbox", defaultValue: st.reminders.before1h },
                { name: "atTime", label: "Reminder at the scheduled time", type: "checkbox", defaultValue: st.reminders.atTime },
                { name: "overdueGraceMinutes", label: "Overdue alert grace (minutes after due)", type: "number", defaultValue: String(st.reminders.overdueGraceMinutes) },
                { name: "deliveryMaxAttempts", label: "Delivery retry attempts", type: "number", defaultValue: String(st.reminders.deliveryMaxAttempts) },
                { name: "onboardingHours", label: "Onboarding SLA (hours)", type: "number", defaultValue: String(st.sla.onboardingHours) },
                { name: "assignmentWorkingHours", label: "Assignment SLA (working hours)", type: "number", defaultValue: String(st.sla.assignmentWorkingHours) },
                { name: "maxUnreachableAttempts", label: "Unreachable attempts before outreach review", type: "number", defaultValue: String(st.sla.maxUnreachableAttempts) },
                { name: "retryAfterHours", label: "Retry after unsuccessful contact (hours)", type: "number", defaultValue: String(st.sla.retryAfterHours) },
              ]} />
            </CardHeader>
            <CardContent><KeyValue items={[["Reminders", [st.reminders.before24h && "24h before", st.reminders.before1h && "1h before", st.reminders.atTime && "at time"].filter(Boolean).join(" · ") || "Off"], ["Overdue alert", `${st.reminders.overdueGraceMinutes} min after due`], ["Escalation timing", "Per escalation rule"], ["Onboarding SLA", `${st.sla.onboardingHours} h`], ["Assignment SLA", `${st.sla.assignmentWorkingHours} working h`], ["Outreach review after", `${st.sla.maxUnreachableAttempts} unreachable attempts`]]} /></CardContent>
          </Card>
          <Card className="lg:col-span-2">
            <CardHeader className="flex flex-row items-start justify-between"><div><CardTitle>Quality checks, fraud detection &amp; duplicate matching</CardTitle><CardDescription>Flags send points to team-leader review; they never block care.</CardDescription></div>
              <FormDialog wide trigger={<Button size="sm" variant="outline">Edit</Button>} title="Quality, fraud & duplicate rules" action={fraudSettingsForm} fields={[
                { name: "minMinutesStartToComplete", label: "Flag if completed within N minutes of starting", type: "number", defaultValue: String(st.fraud.minMinutesStartToComplete) },
                { name: "minConsultationMinutes", label: "Flag clinical sessions shorter than (min)", type: "number", defaultValue: String(st.fraud.minConsultationMinutes) },
                { name: "burstWindowMinutes", label: "Burst window (minutes)", type: "number", defaultValue: String(st.fraud.burstWindowMinutes) },
                { name: "burstMaxCompletions", label: "Max completions in burst window", type: "number", defaultValue: String(st.fraud.burstMaxCompletions) },
                { name: "duplicateSummaryLookback", label: "Copy-paste check: last N records", type: "number", defaultValue: String(st.fraud.duplicateSummaryLookback) },
                { name: "backdatedContactHours", label: "Flag contact time backdated by more than (h)", type: "number", defaultValue: String(st.fraud.backdatedContactHours) },
                { name: "maxReschedulesBeforeFlag", label: "Flag after N reschedules", type: "number", defaultValue: String(st.fraud.maxReschedulesBeforeFlag) },
                { name: "matchPhone", label: "Duplicate match: phone", type: "checkbox", defaultValue: st.duplicates.matchPhone },
                { name: "matchEmail", label: "Duplicate match: email", type: "checkbox", defaultValue: st.duplicates.matchEmail },
                { name: "matchNameAndAge", label: "Duplicate match: name + age / DOB", type: "checkbox", defaultValue: st.duplicates.matchNameAndAge },
              ]} />
            </CardHeader>
            <CardContent><KeyValue items={[["Fast completion", `< ${st.fraud.minMinutesStartToComplete} min`], ["Short session", `< ${st.fraud.minConsultationMinutes} min`], ["Burst", `> ${st.fraud.burstMaxCompletions} in ${st.fraud.burstWindowMinutes} min`], ["Copy-paste summaries", `last ${st.fraud.duplicateSummaryLookback} records`], ["Backdated contact", `> ${st.fraud.backdatedContactHours} h`], ["Duplicate matching", [st.duplicates.matchPhone && "phone", st.duplicates.matchEmail && "email", st.duplicates.matchNameAndAge && "name+age"].filter(Boolean).join(", ")]]} /></CardContent>
          </Card>
        </div>
      )}

      {tab === "rewards" && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader className="flex flex-row items-start justify-between"><div><CardTitle>Reward economics</CardTitle><CardDescription>Changes apply to new activity and new redemption requests only</CardDescription></div>
              <FormDialog wide trigger={<Button size="sm" variant="outline">Edit</Button>} title="Reward economics" action={rewardSettingsForm} notice={<Alert variant="warning"><AlertDescription>Review reward rules, caps and eligibility against applicable payroll and tax requirements before changing values.</AlertDescription></Alert>} fields={[
                { name: "enabled", label: "Reward programme enabled", type: "checkbox", wide: true, defaultValue: st.rewards.enabled },
                { name: "rupeesPer100", label: "₹ value of 100 points", type: "number", defaultValue: String(st.rewards.paisePerPoint) },
                { name: "minRedemptionPoints", label: "Minimum redemption (points)", type: "number", defaultValue: String(st.rewards.minRedemptionPoints) },
                { name: "monthlyBudgetRupees", label: "Monthly payout budget (₹)", type: "number", defaultValue: String(st.rewards.monthlyBudgetPaise / 100) },
                { name: "globalDailyCap", label: "Daily points cap per employee", type: "number", defaultValue: String(st.rewards.globalDailyCap) },
                { name: "earlyCompletionWindowHours", label: "Earliest completion before schedule (h)", type: "number", defaultValue: String(st.rewards.earlyCompletionWindowHours) },
                { name: "onTimeGraceMinutes", label: "On-time grace after due (min)", type: "number", defaultValue: String(st.rewards.onTimeGraceMinutes) },
              ]} />
            </CardHeader>
            <CardContent><KeyValue items={[["Programme", st.rewards.enabled ? "Enabled" : "Disabled"], ["Conversion", `100 points = ${rupees(st.rewards.paisePerPoint * 100)}`], ["Minimum redemption", `${st.rewards.minRedemptionPoints} points`], ["Monthly budget", rupees(st.rewards.monthlyBudgetPaise)], ["Daily cap", `${st.rewards.globalDailyCap} points`], ["On-time grace", `${st.rewards.onTimeGraceMinutes} min`]]} /></CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Safeguards built into the reward engine</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm text-muted-foreground">
              <p>• Only verified, timely, documented journey activities earn points — ad-hoc extra calls never do.</p>
              <p>• Each milestone can earn a rule once (retries included); idempotency keys make duplicates impossible.</p>
              <p>• No points for unsuccessful contact — and no penalty either. Escalations count as handled.</p>
              <p>• No rule rewards medication reduction, discontinuation, or glucose/HbA1c outcomes.</p>
              <p>• Per-rule and global daily caps; fraud signals send points to review; rejected evidence can be appealed.</p>
              <p>• Ledger is append-only (database trigger) and hash-chained per employee; verify it from the Wallet page.</p>
            </CardContent>
          </Card>
        </div>
      )}

      {tab === "rules" && (
        <Card className="py-0">
          <Table>
            <TableHeader><TableRow><TableHead>Rule</TableHead><TableHead className="text-right">Points</TableHead><TableHead>Conditions</TableHead><TableHead>Version</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>
              {((out.rules ?? []) as Awaited<ReturnType<typeof listRulesWithVersions>>).map((r) => {
                const c = r.current?.conditions ?? {};
                return (
                  <TableRow key={r.id}>
                    <TableCell><span className="font-medium">{r.name}</span>{!r.isActive && <Badge variant="muted" className="ml-2">Inactive</Badge>}<span className="block max-w-md text-xs text-muted-foreground">{r.description}</span></TableCell>
                    <TableCell className="text-right font-heading text-lg font-semibold tabular">+{r.current?.points}</TableCell>
                    <TableCell className="max-w-sm text-xs text-muted-foreground">{[c.taskTypes?.length ? `Types: ${c.taskTypes.join(", ")}` : null, c.requireOnTime && "on time", c.requireReview && "needs review", c.dailyCap && `cap ${c.dailyCap}/day`, c.minCompleteness && `docs ≥ ${c.minCompleteness}%`].filter(Boolean).join(" · ") || "—"}</TableCell>
                    <TableCell className="text-xs">v{r.current?.version} · from {fmtDateTime(r.current?.effectiveFrom)}<span className="block text-muted-foreground">{r.versions.length} version(s)</span></TableCell>
                    <TableCell className="text-right">
                      <FormDialog wide trigger={<Button size="sm" variant="outline">New version</Button>} title={`New version · ${r.name}`} description="Earlier ledger entries keep referencing the version that awarded them." action={ruleVersionForm.bind(null, r.id)} fields={[
                        { name: "points", label: "Points", type: "number", required: true, defaultValue: String(r.current?.points ?? 0), min: 0, max: 1000 },
                        { name: "effectiveFrom", label: "Effective from (blank = now)", type: "date" },
                        { name: "taskTypes", label: "Qualifying task types", type: "multicheck", wide: true, options: taskTypeOpts, defaultValue: c.taskTypes ?? [] },
                        { name: "requireOnTime", label: "Must be completed on time", type: "checkbox", defaultValue: Boolean(c.requireOnTime) },
                        { name: "requireReview", label: "Requires team leader evidence approval", type: "checkbox", defaultValue: Boolean(c.requireReview) },
                        { name: "dailyCap", label: "Daily cap (points, optional)", type: "number", defaultValue: c.dailyCap ? String(c.dailyCap) : "" },
                        { name: "minCompleteness", label: "Min documentation completeness % (documentation rules)", type: "number", defaultValue: c.minCompleteness ? String(c.minCompleteness) : "" },
                        { name: "isActive", label: "Rule active", type: "checkbox", defaultValue: r.isActive },
                        { name: "changeNote", label: "Change note", type: "textarea", required: true },
                      ]} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}

      {tab === "journeys" && (
        <div className="space-y-6">
          <FormDialog trigger={<Button variant="outline"><Plus />New template from copy</Button>} title="Create journey template" description="Starts as a draft copy of an existing version." action={createTemplateForm} fields={[
            { name: "name", label: "Name", required: true }, { name: "code", label: "Code (lowercase_with_underscores)", required: true },
            { name: "basedOn", label: "Copy from", type: "select", required: true, options: ((out.templates ?? []) as Awaited<ReturnType<typeof listTemplates>>).flatMap((t) => t.versions.map((v) => ({ value: v.id, label: `${t.name} v${v.version}` }))) },
            { name: "description", label: "Description", type: "textarea" },
          ]} />
          {((out.templates ?? []) as Awaited<ReturnType<typeof listTemplates>>).map((t) => {
            const pub = t.versions.find((v) => v.status === "published") ?? t.versions[0];
            const ms = pub ? expandMilestones(pub.definition) : [];
            return (
              <Card key={t.id}>
                <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
                  <div><CardTitle>{t.name}</CardTitle><CardDescription>{t.description} · {t.cycleDays}-day cycle · {ms.length} scheduled activities</CardDescription></div>
                  {pub && <TemplateEditor templateId={t.id} templateName={t.name} initial={JSON.stringify(pub.definition, null, 2)} />}
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex flex-wrap gap-2 text-xs">{t.versions.map((v) => <span key={v.id} className="flex items-center gap-1 rounded-md border px-2 py-1">v{v.version} <StatusBadge status={v.status} /> · {v.journeys} journeys · {v.changeNote}{v.status === "draft" && <ActionButton action={publishTemplateAction.bind(null, v.id)} variant="ghost">Publish</ActionButton>}</span>)}</div>
                  {pub && (
                    <div className="grid gap-4 lg:grid-cols-4">
                      {pub.definition.phases.map((ph) => (
                        <div key={ph.number} className="rounded-lg bg-muted/50 p-3">
                          <p className="text-sm font-semibold">{ph.number}. {ph.name}</p><p className="mb-2 text-xs text-muted-foreground">Days {ph.startDay}–{ph.endDay}</p>
                          <ul className="space-y-1 text-xs">{ms.filter((m) => m.phase === ph.number).map((m) => <li key={`${m.key}-${m.occurrence}`} className="flex justify-between gap-2"><span className="truncate">{m.title}</span><span className="shrink-0 tabular text-muted-foreground">D{m.dayOffset}</span></li>)}</ul>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {tab === "tasktypes" && (() => {
        const typeFields = (t?: Awaited<ReturnType<typeof taskTypeList>>[number]): Field[] => [
          ...(t ? [] : [{ name: "code", label: "Code", required: true } as Field]),
          { name: "name", label: "Name", required: true, defaultValue: t?.name }, { name: "category", label: "Category", type: "select", required: true, defaultValue: t?.category ?? "clinical", options: ["clinical", "communication", "review", "admin"].map((x) => ({ value: x, label: titleCase(x) })) },
          { name: "defaultRole", label: "Default role", type: "select", required: true, defaultValue: t?.defaultRole ?? "nutritionist", options: [{ value: "nutritionist", label: "Nutritionist" }, { value: "operations", label: "Operations" }, { value: "team_leader", label: "Team leader" }] },
          { name: "defaultDurationMinutes", label: "Typical duration (min)", type: "number", defaultValue: String(t?.defaultDurationMinutes ?? 20) },
          { name: "difficultyWeight", label: "Difficulty weight (0.5–5)", type: "number", step: "0.5", defaultValue: String(t?.difficultyWeight ?? 1) },
          { name: "minSummaryChars", label: "Minimum summary length", type: "number", defaultValue: String(t?.minSummaryChars ?? 30) },
          { name: "requiresContact", label: "Requires patient contact", type: "checkbox", defaultValue: t?.requiresContact ?? true },
          { name: "isActive", label: "Active", type: "checkbox", defaultValue: t?.isActive ?? true },
          { name: "description", label: "Description", type: "textarea", defaultValue: t?.description ?? "" },
        ];
        return (
          <div className="space-y-3">
            <FormDialog wide trigger={<Button variant="outline"><Plus />New task type</Button>} title="New task type" action={taskTypeForm.bind(null, null)} fields={typeFields()} />
            <Card className="py-0"><Table>
              <TableHeader><TableRow><TableHead>Task type</TableHead><TableHead>Category</TableHead><TableHead>Role</TableHead><TableHead className="text-right">Weight</TableHead><TableHead className="text-right">Min summary</TableHead><TableHead /></TableRow></TableHeader>
              <TableBody>{((out.taskTypes ?? []) as Awaited<ReturnType<typeof taskTypeList>>).map((t) => (
                <TableRow key={t.code}><TableCell><span className="font-medium">{t.name}</span>{!t.isActive && <Badge variant="muted" className="ml-2">Inactive</Badge>}<code className="block text-[11px] text-muted-foreground">{t.code}</code></TableCell><TableCell className="capitalize">{t.category}</TableCell><TableCell>{ROLE_LABELS[t.defaultRole]}</TableCell><TableCell className="text-right tabular">{t.difficultyWeight}</TableCell><TableCell className="text-right tabular">{t.minSummaryChars}</TableCell>
                  <TableCell className="text-right"><FormDialog wide trigger={<Button size="sm" variant="ghost">Edit</Button>} title={`Edit ${t.name}`} action={taskTypeForm.bind(null, t.code)} fields={typeFields(t)} /></TableCell></TableRow>
              ))}</TableBody>
            </Table></Card>
          </div>
        );
      })()}

      {tab === "escalations" && (
        <Card className="py-0"><Table>
          <TableHeader><TableRow><TableHead>Rule</TableHead><TableHead>Threshold</TableHead><TableHead>Notifies</TableHead><TableHead>Severity</TableHead><TableHead>Status</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>{((out.escalationRules ?? []) as (typeof escalationRules.$inferSelect)[]).map((r) => (
            <TableRow key={r.code}><TableCell><span className="font-medium">{r.name}</span><span className="block max-w-md text-xs text-muted-foreground">{r.description}</span></TableCell><TableCell className="tabular">{r.thresholdValue} {r.thresholdUnit.replace("_", " ")}</TableCell><TableCell>{titleCase(r.notifyRole)}</TableCell><TableCell><StatusBadge status={r.severity} /></TableCell><TableCell>{r.isActive ? <Badge variant="success">Active</Badge> : <Badge variant="muted">Off</Badge>}</TableCell>
              <TableCell className="text-right"><FormDialog trigger={<Button size="sm" variant="ghost">Edit</Button>} title={r.name} action={escalationRuleForm.bind(null, r.code)} fields={[
                { name: "thresholdValue", label: "Threshold", type: "number", defaultValue: String(r.thresholdValue) },
                { name: "thresholdUnit", label: "Unit", type: "select", required: true, defaultValue: r.thresholdUnit, options: ["working_hours", "hours", "minutes", "attempts"].map((x) => ({ value: x, label: titleCase(x) })) },
                { name: "notifyRole", label: "Owner / notify", type: "select", required: true, defaultValue: r.notifyRole, options: ["team_leader", "operations_lead", "clinician", "super_admin"].map((x) => ({ value: x, label: titleCase(x) })) },
                { name: "severity", label: "Severity", type: "select", required: true, defaultValue: r.severity, options: SEVERITY },
                { name: "isActive", label: "Active", type: "checkbox", defaultValue: r.isActive },
              ]} /></TableCell></TableRow>
          ))}</TableBody>
        </Table></Card>
      )}

      {tab === "clinical" && (() => {
        const th = (out.thresholds ?? []) as (typeof clinicalAlertThresholds.$inferSelect)[];
        const demo = th.some((t) => t.status === "approved" && (t.approvedByName ?? "").includes("DEMO"));
        return (
          <div className="space-y-6">
            {demo && <Alert variant="destructive"><AlertTriangle /><AlertTitle>Demo thresholds are active</AlertTitle><AlertDescription>Replace them with values approved by your medical team before using this system with real patients.</AlertDescription></Alert>}
            <div className="grid gap-6 lg:grid-cols-2">
              <Card>
                <CardHeader className="flex flex-row items-start justify-between"><div><CardTitle>Clinical alert thresholds</CardTitle><CardDescription>Only clinician-approved thresholds trigger escalations to a qualified clinician.</CardDescription></div>
                  <FormDialog wide trigger={<Button size="sm" variant="outline"><Plus />Add</Button>} title="New threshold" description="Without an approving clinician name the threshold is saved as a draft and does not fire." action={thresholdForm} fields={[
                    { name: "metricType", label: "Measurement", type: "select", required: true, options: Object.entries(METRIC_META).map(([k, v]) => ({ value: k, label: v.label })) },
                    { name: "comparator", label: "Condition", type: "select", required: true, options: [{ value: "gte", label: "≥" }, { value: "gt", label: ">" }, { value: "lte", label: "≤" }, { value: "lt", label: "<" }] },
                    { name: "value", label: "Value", type: "number", step: "0.1", required: true }, { name: "unit", label: "Unit", type: "select", required: true, options: ["mg/dL", "mmol/L", "%", "kg", "mmHg"].map((u) => ({ value: u, label: u })) },
                    { name: "severity", label: "Severity", type: "select", required: true, options: SEVERITY }, { name: "approvedByName", label: "Approving clinician (name & registration no.)" },
                    { name: "message", label: "Message shown on the escalation", type: "textarea", required: true },
                  ]} />
                </CardHeader>
                <CardContent className="space-y-2 text-sm">{th.map((t) => (
                  <div key={t.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
                    <div><p className="font-medium">{METRIC_META[t.metricType].label} {t.comparator.replace("gte", "≥").replace("gt", ">").replace("lte", "≤").replace("lt", "<")} {t.value} {t.unit}</p><p className="text-xs text-muted-foreground">{t.message}</p><p className="text-xs text-muted-foreground">{t.approvedByName ? `Approved by ${t.approvedByName}` : "Not approved"}</p></div>
                    <div className="flex items-center gap-1"><StatusBadge status={t.severity} /><StatusBadge status={t.status} />
                      {t.status !== "retired" && <FormDialog trigger={<Button size="sm" variant="ghost">Change</Button>} title="Approve or retire" action={thresholdStatusForm.bind(null, t.id)} fields={[{ name: "status", label: "Status", type: "select", required: true, options: [{ value: "approved", label: "Approved" }, { value: "retired", label: "Retired" }] }, { name: "approvedByName", label: "Approving clinician", showIf: { field: "status", equals: "approved" } }]} />}
                    </div>
                  </div>
                ))}</CardContent>
              </Card>
              <Card>
                <CardHeader className="flex flex-row items-start justify-between"><div><CardTitle>Clinical escalation protocol</CardTitle><CardDescription>Shown on every clinical escalation</CardDescription></div>
                  <FormDialog wide trigger={<Button size="sm" variant="outline">Edit</Button>} title="Clinical escalation protocol" description="Use the protocol approved by your medical team." action={clinicalSettingsForm} fields={[
                    { name: "escalationProtocol", label: "Protocol steps (one per line)", type: "textarea", defaultValue: st.clinical.escalationProtocol.join("\n") },
                    { name: "keywords", label: "Concerning symptom keywords (one per line)", type: "textarea", defaultValue: st.clinical.concerningSymptomKeywords.join("\n") },
                    { name: "disclaimer", label: "Clinical disclaimer", type: "textarea", defaultValue: st.clinical.disclaimer },
                  ]} />
                </CardHeader>
                <CardContent className="space-y-3 text-sm"><ol className="list-decimal space-y-1 pl-5">{st.clinical.escalationProtocol.map((p) => <li key={p}>{p}</li>)}</ol><p className="text-xs text-muted-foreground">Keywords: {st.clinical.concerningSymptomKeywords.join(", ")}</p></CardContent>
              </Card>
            </div>
          </div>
        );
      })()}

      {tab === "plans" && (() => {
        const tpls = ((out.templates ?? []) as Awaited<ReturnType<typeof listTemplates>>).map((t) => ({ value: t.id, label: t.name }));
        const planFields = (p?: typeof membershipPlans.$inferSelect): Field[] => [
          { name: "code", label: "Code", required: true, defaultValue: p?.code }, { name: "name", label: "Name", required: true, defaultValue: p?.name },
          { name: "durationMonths", label: "Duration (months)", type: "number", required: true, defaultValue: String(p?.durationMonths ?? 3) }, { name: "priceRupees", label: "Price (₹, optional)", type: "number", defaultValue: p?.pricePaise ? String(p.pricePaise / 100) : "" },
          { name: "journeyTemplateId", label: "First-cycle template", type: "select", required: true, defaultValue: p?.journeyTemplateId, options: tpls },
          { name: "continuationTemplateId", label: "Continuation template", type: "select", defaultValue: p?.continuationTemplateId ?? "", options: tpls },
          { name: "externalProductNames", label: "GoHighLevel product names (one per line)", type: "textarea", defaultValue: (p?.externalProductNames ?? []).join("\n") },
          { name: "isActive", label: "Active", type: "checkbox", defaultValue: p?.isActive ?? true },
        ];
        return (
          <div className="space-y-3">
            <FormDialog wide trigger={<Button variant="outline"><Plus />New plan</Button>} title="New membership plan" action={planForm.bind(null, null)} fields={planFields()} />
            <Card className="py-0"><Table>
              <TableHeader><TableRow><TableHead>Plan</TableHead><TableHead>Duration</TableHead><TableHead>Price</TableHead><TableHead>Journey</TableHead><TableHead>External product names</TableHead><TableHead /></TableRow></TableHeader>
              <TableBody>{((out.plans ?? []) as (typeof membershipPlans.$inferSelect)[]).map((p) => (
                <TableRow key={p.id}><TableCell><span className="font-medium">{p.name}</span><code className="block text-[11px] text-muted-foreground">{p.code}</code></TableCell><TableCell>{p.durationMonths} months</TableCell><TableCell>{p.pricePaise ? rupees(p.pricePaise) : "—"}</TableCell><TableCell className="text-xs">{tpls.find((t) => t.value === p.journeyTemplateId)?.label}{p.continuationTemplateId && <span className="block text-muted-foreground">then {tpls.find((t) => t.value === p.continuationTemplateId)?.label}</span>}</TableCell><TableCell className="text-xs">{p.externalProductNames.join(", ")}</TableCell>
                  <TableCell className="text-right"><FormDialog wide trigger={<Button size="sm" variant="ghost">Edit</Button>} title={`Edit ${p.name}`} action={planForm.bind(null, p.id)} fields={planFields(p)} /></TableCell></TableRow>
              ))}</TableBody>
            </Table></Card>
          </div>
        );
      })()}

      {tab === "roles" && (
        <Card>
          <CardHeader><CardTitle>Roles &amp; permissions</CardTitle><CardDescription>Action permissions are enforced on the server. Data visibility (which patients each role can see) is fixed per role and enforced by PostgreSQL row-level security: nutritionists see assigned patients, team leaders see their team, operations see administrative data only, Super Admin sees all.</CardDescription></CardHeader>
          <CardContent>
            <PermissionMatrix roles={(Object.keys(ROLE_LABELS) as Role[]).map((k) => ({ key: k, label: ROLE_LABELS[k] }))} permissions={Object.entries(PERMISSIONS).map(([key, label]) => ({ key, label }))} granted={out.perms as Record<string, string[]>} locked={LOCKED_SUPER_ADMIN} />
          </CardContent>
        </Card>
      )}

      {tab === "integrations" && (
        <div className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader className="flex flex-row items-start justify-between"><div><CardTitle>GoHighLevel enrollment webhook</CardTitle><CardDescription>Creates/updates the patient, activates the membership, assigns a nutritionist and generates the journey.</CardDescription></div>
                <FormDialog trigger={<Button size="sm" variant="outline">Edit</Button>} title="GoHighLevel mapping" action={integrationSettingsForm} fields={[{ name: "productNames", label: "Product names treated as L2 Quantum Membership (one per line)", type: "textarea", defaultValue: st.integrations.ghlProductNames.join("\n") }, { name: "defaultPlan", label: "Default plan code", defaultValue: st.integrations.ghlDefaultPlanCode }]} />
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <div className="space-y-1"><p className="text-xs text-muted-foreground">Endpoint (POST)</p><Input readOnly value={`${process.env.APP_URL ?? "http://localhost:3000"}/api/integrations/ghl/webhook`} className="font-mono text-xs" aria-label="Webhook URL" /></div>
                <KeyValue items={[["Authentication", process.env.GHL_WEBHOOK_MODE === "token" ? "Shared token header" : "HMAC-SHA256 signature + timestamp"], ["Secret configured", process.env.GHL_WEBHOOK_SECRET ? "Yes" : "No — webhook rejects all requests"], ["Idempotency", "event_id (or body hash)"], ["Product names", st.integrations.ghlProductNames.join(", ")]]} />
                <p className="text-xs text-muted-foreground">No patient data is sent back to GoHighLevel. See docs/INTEGRATIONS.md for the payload format.</p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Notification channels</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex justify-between"><span>In-app notifications</span><Badge variant="success">Live</Badge></div>
                <div className="flex justify-between"><span>Browser push (Web Push / VAPID)</span>{pushConfigured() ? <Badge variant="success">Configured</Badge> : <Badge variant="muted">Not configured</Badge>}</div>
                <div className="flex justify-between"><span>Email (SMTP)</span>{emailConfigured() ? <Badge variant="success">Configured</Badge> : <Badge variant="muted">Not configured</Badge>}</div>
                <div className="flex justify-between"><span>WhatsApp Business API</span><Badge variant="warning">Placeholder — not live</Badge></div>
                <div className="flex justify-between"><span>Google Calendar</span><Badge variant="info">ICS feed live · API sync placeholder</Badge></div>
              </CardContent>
            </Card>
          </div>
          <Card>
            <CardHeader className="flex flex-row items-start justify-between"><div><CardTitle>Background scheduler</CardTitle><CardDescription>Runs via <code>npm run worker</code> or POST /api/cron/tick (CRON_SECRET). Jobs are idempotent.</CardDescription></div><ActionButton action={runTickAction} variant="outline" success="Scheduler tick completed">Run now</ActionButton></CardHeader>
            <CardContent><Table><TableHeader><TableRow><TableHead>Job</TableHead><TableHead>Started</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Processed</TableHead><TableHead>Error</TableHead></TableRow></TableHeader>
              <TableBody>{((out.jobs ?? []) as Awaited<ReturnType<typeof recentJobRuns>>).map((j) => <TableRow key={j.id}><TableCell className="font-mono text-xs">{j.jobName}</TableCell><TableCell className="text-xs">{fmtRelative(j.startedAt)}</TableCell><TableCell><StatusBadge status={j.status === "succeeded" ? "sent" : j.status === "failed" ? "failed" : "pending"} label={j.status} /></TableCell><TableCell className="text-right tabular">{j.processed}</TableCell><TableCell className="max-w-xs truncate text-xs text-destructive">{j.error}</TableCell></TableRow>)}</TableBody></Table></CardContent>
          </Card>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card><CardHeader><CardTitle>Webhook events</CardTitle></CardHeader><CardContent className="space-y-2 text-sm">{((out.webhooks ?? []) as { id: string; eventId: string; status: string; attempts: number; error: string | null; receivedAt: Date; patientId: string | null }[]).map((w) => <div key={w.id} className="flex items-center justify-between gap-2 rounded-md border p-2"><div className="min-w-0"><p className="truncate font-mono text-xs">{w.eventId}</p><p className="text-xs text-muted-foreground">{fmtDateTime(w.receivedAt)} · {w.attempts} attempt(s){w.error ? ` · ${w.error}` : ""}</p></div><div className="flex items-center gap-1"><StatusBadge status={w.status} />{w.status === "failed" && <ActionButton action={retryWebhookAction.bind(null, w.id)} variant="ghost">Retry</ActionButton>}{w.patientId && <Button size="sm" variant="ghost" asChild><Link href={`/patients/${w.patientId}`}>Patient</Link></Button>}</div></div>)}{!((out.webhooks ?? []) as unknown[]).length && <p className="text-muted-foreground">No webhook events received yet.</p>}</CardContent></Card>
            <Card><CardHeader><CardTitle>Delivery log</CardTitle><CardDescription>External deliveries with retry status</CardDescription></CardHeader><CardContent className="space-y-1 text-xs">{((out.deliveries ?? []) as { d: typeof notificationDeliveries.$inferSelect; category: string; user: string }[]).map((d) => <div key={d.d.id} className="flex justify-between gap-2 border-b py-1 last:border-0"><span>{d.d.channel} · {d.category} · {d.user}</span><span className="flex items-center gap-1 text-muted-foreground">{d.d.lastError ?? ""} <StatusBadge status={d.d.status} /></span></div>)}</CardContent></Card>
          </div>
        </div>
      )}

      {tab === "audit" && (
        <Card>
          <CardHeader><CardTitle>Audit history</CardTitle><CardDescription>{(out.auditCount as number) ?? 0} immutable entries (UPDATE/DELETE blocked by the database). Includes sign-ins, record views, exports and every change.</CardDescription></CardHeader>
          <CardContent className="space-y-3">
            <form action="/settings" className="flex gap-2"><input type="hidden" name="tab" value="audit" /><Input name="q" defaultValue={sp.q} placeholder="Filter by action, entity or text…" className="max-w-sm" /><Button type="submit" variant="outline">Filter</Button></form>
            <Table><TableHeader><TableRow><TableHead>When</TableHead><TableHead>Actor</TableHead><TableHead>Action</TableHead><TableHead>Summary</TableHead><TableHead>IP</TableHead></TableRow></TableHeader>
              <TableBody>{((out.audit ?? []) as { a: typeof auditLogs.$inferSelect; actorName: string | null }[]).map((a) => <TableRow key={a.a.id}><TableCell className="text-xs whitespace-nowrap">{fmtDateTime(a.a.createdAt)}</TableCell><TableCell className="text-xs">{a.actorName ?? (a.a.actorRole === "anonymous" ? "Unknown" : "System")}</TableCell><TableCell className="font-mono text-[11px]">{a.a.action}</TableCell><TableCell className="max-w-xl text-xs">{a.a.summary}</TableCell><TableCell className="text-xs text-muted-foreground">{a.a.ip ?? ""}</TableCell></TableRow>)}</TableBody></Table>
          </CardContent>
        </Card>
      )}
      <p className="mt-6 text-xs text-muted-foreground">Signed in as {actor.name}. Today {todayStr()} (Asia/Kolkata).</p>
    </>
  );
}
