import Link from "next/link";
import { and, desc, eq } from "drizzle-orm";
import { ArrowLeft, CalendarPlus, Download, FileText, Pencil, Plus, ShieldAlert, UserRoundCog } from "lucide-react";
import { load, perms } from "@/server/page";
import { getPatientDetail } from "@/server/services/patients";
import { journeySummary } from "@/server/services/journeys";
import { REVIEW_CALL_INTERVALS, reviewCallStatus } from "@/server/services/review-calls";
import { listTasks } from "@/server/services/tasks";
import { lifestyleForPatient, medicationsForPatient, metricsForPatient, METRIC_META } from "@/server/services/health";
import { listDocuments } from "@/server/services/documents";
import { listComments } from "@/server/services/collaboration";
import { lookups } from "@/server/services/lookups";
import { nutritionistWorkloads, ledTeamIds } from "@/server/services/assignment";
import { getSettings } from "@/server/settings";
import { asSystem } from "@/server/db";
import { auditLogs, followUpRecords, taskTypes, tasks, users, escalations } from "@/server/db/schema";
import { toCard } from "@/server/views";
import { PageHeader, KeyValue, StatusBadge, TabLinks, EmptyState, Section } from "@/components/common";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FormDialog, type Field } from "@/components/form-dialog";
import { JourneyProgress, JourneyTimeline } from "@/components/patients/journey-timeline";
import { TaskCard } from "@/components/tasks/task-card";
import { TrendChart, type TrendPoint } from "@/components/charts/charts";
import { CommentThread } from "@/components/comments";
import { UploadDocument } from "@/components/patients/upload-document";
import { VerifyMetricButton } from "@/components/patients/verify-metric";
import { reviewCallForm, adhocForm, assignForm, consentForm, consultationForm, editAdminForm, editClinicalForm, endJourneyForm, eraseForm, lifestyleForm, medicationForm, medicationStopForm, metricForm, nextCycleForm } from "@/actions/forms";
import { fmtDate, fmtDateTime, fmtRelative, localInputFromNow, todayStr } from "@/lib/time";
import { workingInputFromNow } from "@/server/workdays";
import { titleCase } from "@/lib/format";

export default async function PatientPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const { id } = await params;
  const tab = (await searchParams).tab ?? "overview";
  const { actor, data } = await load(async (tx, actor) => {
    const p = await getPatientDetail(tx, actor, id);
    const journey = await journeySummary(tx, id);
    const pm = await perms(tx, actor, ["patients.update_admin", "patients.update_clinical", "patients.assign_initial", "patients.reassign_team", "patients.reassign_any", "patients.erase", "patients.export_data", "consultations.schedule", "tasks.create_adhoc", "clinical.record", "clinical.verify", "journeys.manage", "documents.upload"]);
    const lk = await lookups(tx);
    const settings = await getSettings(tx);
    const reviewCalls = await reviewCallStatus(tx, id);
    const out: Record<string, unknown> = {};
    if (tab === "tasks" || tab === "overview") {
      const min = new Map((await tx.select({ c: taskTypes.code, m: taskTypes.minSummaryChars }).from(taskTypes)).map((r) => [r.c, r.m]));
      out.open = (await listTasks(tx, actor, { scope: "open", assigneeId: "all", patientId: id, limit: 100 })).map((t) => toCard(t, actor, min));
    }
    if (tab === "tasks") {
      out.history = await tx
        .select({ r: followUpRecords, title: tasks.title, employee: users.fullName, status: tasks.status, onTime: tasks.onTime })
        .from(followUpRecords).innerJoin(tasks, eq(tasks.id, followUpRecords.taskId)).innerJoin(users, eq(users.id, followUpRecords.employeeId))
        .where(eq(followUpRecords.patientId, id)).orderBy(desc(followUpRecords.contactAt)).limit(200);
    }
    if (tab === "health" && p.clinicalAccess) {
      out.metrics = await metricsForPatient(tx, id);
      out.lifestyle = await lifestyleForPatient(tx, id);
      out.medications = await medicationsForPatient(tx, id);
    }
    if (tab === "documents") out.documents = await listDocuments(tx, id);
    if (tab === "notes") out.comments = await listComments(tx, "patient", id);
    if (tab === "activity") {
      out.audit = actor.role === "super_admin" ? await tx.select({ a: auditLogs, actorName: users.fullName }).from(auditLogs).leftJoin(users, eq(users.id, auditLogs.actorId)).where(and(eq(auditLogs.entityType, "patient"), eq(auditLogs.entityId, id))).orderBy(desc(auditLogs.createdAt)).limit(200) : [];
      out.escalations = await tx.select().from(escalations).where(eq(escalations.patientId, id)).orderBy(desc(escalations.createdAt));
    }
    let assignable = lk.nutritionists;
    if (!pm["patients.reassign_any"] && pm["patients.reassign_team"]) {
      const led = await ledTeamIds(tx, actor.id);
      assignable = lk.nutritionists.filter((n) => n.teamId && led.includes(n.teamId));
    }
    const workloads = await asSystem(tx, () => nutritionistWorkloads(tx));
    // Default pickers to a working day (no tasks on Sundays).
    const defaults = { consultAt: workingInputFromNow(26, settings), followUpAt: workingInputFromNow(24, settings), now: localInputFromNow(0) };
    return { p, journey, pm, lk, out, assignable, workloads, settings, defaults, reviewCalls };
  });
  const { p, journey, pm, lk, out, reviewCalls } = data;
  const canAssign = pm["patients.reassign_any"] || pm["patients.reassign_team"] || (!p.nutritionist && pm["patients.assign_initial"]);
  const base = `/patients/${id}`;
  const tabs: [string, string, number?][] = [["overview", "Overview"], ["journey", "Journey"], ["tasks", "Tasks & follow-ups"], ...(p.clinicalAccess ? ([["health", "Health"]] as [string, string][]) : []), ["documents", "Documents"], ["notes", "Notes"], ["activity", "Activity"]];
  const openTasks = (out.open ?? []) as ReturnType<typeof toCard>[];

  const assignFields: Field[] = [
    { name: "nutritionistId", label: "Nutritionist", type: "select", required: true, options: [...(pm["patients.reassign_any"] || pm["patients.assign_initial"] ? [{ value: "auto", label: "Automatic (workload-based)" }] : []), ...data.assignable.filter((n) => n.id !== p.nutritionist?.id).map((n) => { const w = data.workloads.find((x) => x.id === n.id); return { value: n.id, label: `${n.name}${w ? ` — ${w.activePatients}/${w.maxPatients} patients${w.onLeave ? " · on leave" : ""}` : ""}` }; })] },
    { name: "reason", label: "Reason", type: "textarea", required: Boolean(p.nutritionist), placeholder: "Why is this patient being (re)assigned?" },
    ...(p.nutritionist ? [{ name: "handoverNote", label: "Handover note for the new nutritionist", type: "textarea" as const, placeholder: "Context, preferences, open concerns…" }] : []),
  ];

  return (
    <>
      <Link href="/patients" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" />Patients</Link>
      <PageHeader
        eyebrow={`${p.patientCode} · ${p.membership?.planName ?? "No membership"}`}
        title={p.fullName}
        description={<span className="flex flex-wrap items-center gap-1.5 pt-1"><StatusBadge status={p.status} /><StatusBadge status={p.engagementStatus} />{p.onboardingStatus !== "completed" ? <Badge variant="info">Onboarding {p.onboardingStatus.replace("_", " ")}</Badge> : <Badge variant="success">Onboarded</Badge>}<span className="text-xs text-muted-foreground">Nutritionist: {p.nutritionist?.name ?? "Unassigned"}{p.team ? ` · ${p.team.name}` : ""}</span></span>}
        actions={<>
          {canAssign && <FormDialog trigger={<Button variant="outline"><UserRoundCog />{p.nutritionist ? "Reassign" : "Assign"}</Button>} title={p.nutritionist ? "Reassign nutritionist" : "Assign nutritionist"} description="Open nutritionist tasks move to the new owner and both employees are notified." fields={assignFields} action={assignForm.bind(null, id)} submitLabel="Save assignment" />}
          {pm["consultations.schedule"] && p.nutritionist && <FormDialog trigger={<Button variant="outline"><CalendarPlus />Schedule consultation</Button>} title="Schedule consultation" description="Re-times a linked journey task, or creates a consultation task for the nutritionist." action={consultationForm.bind(null, id)} submitLabel="Schedule" fields={[
            { name: "consultationType", label: "Consultation type", required: true, defaultValue: "Follow-up", placeholder: "e.g. Initial consultation" },
            { name: "mode", label: "Mode", type: "select", required: true, options: [{ value: "video_call", label: "Video call" }, { value: "phone_call", label: "Phone call" }, { value: "whatsapp", label: "WhatsApp" }, { value: "in_person", label: "In person" }] },
            { name: "scheduledAt", label: "Date & time", type: "datetime", required: true, defaultValue: data.defaults.consultAt, hint: "Working days only — not on Sundays." },
            { name: "durationMinutes", label: "Duration (minutes)", type: "number", defaultValue: "30", min: 10, max: 180 },
            { name: "linkToTaskId", label: "Link to an open journey task (optional)", type: "select", wide: true, options: openTasks.filter((t) => t.assigneeRole === "nutritionist").map((t) => ({ value: t.id, label: `${t.title} · ${fmtDate(t.scheduledAt as Date)}` })) },
            { name: "notes", label: "Notes", type: "textarea" },
          ]} />}
          {pm["tasks.create_adhoc"] && <FormDialog trigger={<Button variant="outline"><Plus />Follow-up</Button>} title="Add follow-up task" description="Ad-hoc follow-ups are tracked and reminded but are not point-eligible." action={adhocForm.bind(null, id)} submitLabel="Create task" fields={[
            { name: "title", label: "Title", required: true, wide: true, placeholder: "e.g. Check blood sugar log after travel" },
            { name: "scheduledAt", label: "Date & time", type: "datetime", required: true, defaultValue: data.defaults.followUpAt, hint: "Working days only — not on Sundays." },
            { name: "priority", label: "Priority", type: "select", required: true, defaultValue: "normal", options: [{ value: "normal", label: "Normal" }, { value: "high", label: "High" }, { value: "low", label: "Low" }, { value: "urgent", label: "Urgent" }] },
            { name: "description", label: "Details", type: "textarea" },
          ]} />}
        </>}
      />
      {p.missing.length > 0 && (
        <Alert variant="warning" className="mb-4">
          <ShieldAlert />
          <AlertTitle>Pending information ({p.missing.length})</AlertTitle>
          <AlertDescription>
            <p>{p.missing.map((m) => `${m.label} (${m.owner === "operations" ? "operations" : "nutritionist"})`).join(" · ")}</p>
            {p.infoNotAvailable.length > 0 && <p className="text-xs">Marked not available: {p.infoNotAvailable.join(", ")}</p>}
          </AlertDescription>
        </Alert>
      )}
      {p.missing.length === 0 && p.infoNotAvailable.length > 0 && (
        <p className="mb-4 text-xs text-muted-foreground">Marked not available (patient doesn&apos;t have or won&apos;t share): {p.infoNotAvailable.join(", ")}. Adding the detail to the record later clears this.</p>
      )}
      <TabLinks tabs={tabs} active={tab} base={base} />

      {tab === "overview" && (
        <div className="grid gap-6 xl:grid-cols-3">
          <div className="space-y-6 xl:col-span-2">
            {journey && (
              <Card><CardContent className="pt-1"><JourneyProgress s={journey} />{journey.nextAction && <p className="mt-3 text-sm">Next: {journey.nextAction.taskId ? <Link href={`/tasks/${journey.nextAction.taskId}`} className="font-medium hover:underline">{journey.nextAction.title}</Link> : journey.nextAction.title} · {fmtDate(journey.nextAction.dueDate)}</p>}</CardContent></Card>
            )}
            <Section title="Open tasks" description="All open work for this patient">
              {openTasks.length ? <div className="grid gap-3">{openTasks.slice(0, 6).map((t) => <TaskCard key={t.id} task={t} showAssignee />)}</div> : <EmptyState title="No open tasks" />}
              {openTasks.length > 6 && <Button variant="link" asChild><Link href={`${base}?tab=tasks`}>All {openTasks.length} open tasks →</Link></Button>}
            </Section>
          </div>
          <div className="space-y-6">
            <Card>
              <CardHeader><CardTitle>Membership</CardTitle><CardAction>{p.membership && <StatusBadge status={p.membership.status} />}</CardAction></CardHeader>
              <CardContent>
                {p.membership ? <KeyValue items={[["Plan", p.membership.planName], ["Duration", `${p.membership.durationMonths} months`], ["Enrolled", fmtDate(p.membership.enrollmentDate)], ["Start", fmtDate(p.membership.startDate)], ["End", fmtDate(p.membership.endDate)], ["Days remaining", p.membership.daysRemaining > 0 ? String(p.membership.daysRemaining) : "Ended"], ["Onboarding SLA", fmtDateTime(p.onboardingSlaDueAt)], ["Onboarded", p.onboardingCompletedAt ? fmtDateTime(p.onboardingCompletedAt) : "In progress"]]} /> : <p className="text-sm text-muted-foreground">No membership recorded.</p>}
              </CardContent>
            </Card>
            {reviewCalls && (
              <Card>
                <CardHeader>
                  <CardTitle>Review calls</CardTitle>
                  <CardDescription>A regular call on a fixed cycle, on top of the journey</CardDescription>
                  <CardAction>{pm["journeys.manage"] && p.status === "active" && <FormDialog trigger={<Button size="sm" variant="ghost">{reviewCalls.everyDays ? "Change" : "Set up"}</Button>} title="Review calls" description="The next call is created on the next date of the cycle (never on a Sunday or before onboarding). Only one review call is open at a time, and they stop when the membership ends." action={reviewCallForm.bind(null, id)} fields={[
                    { name: "everyDays", label: "How often", type: "select", required: true, defaultValue: reviewCalls.everyDays ? String(reviewCalls.everyDays) : "15", options: [...(reviewCalls.everyDays && !(REVIEW_CALL_INTERVALS as readonly number[]).includes(reviewCalls.everyDays) ? [{ value: String(reviewCalls.everyDays), label: `Every ${reviewCalls.everyDays} days` }] : []), ...REVIEW_CALL_INTERVALS.map((n) => ({ value: String(n), label: `Every ${n} days` })), { value: "off", label: "No review calls (stop)" }] },
                    { name: "startDate", label: "Count the days from", type: "date", defaultValue: reviewCalls.startDate ?? reviewCalls.joinedOn ?? todayStr(), hint: reviewCalls.joinedOn ? `Joined on ${fmtDate(reviewCalls.joinedOn)}. Example: every 15 days from the joining date.` : "Usually the joining date.", showIf: { field: "everyDays", equals: REVIEW_CALL_INTERVALS.map(String).concat(reviewCalls.everyDays ? [String(reviewCalls.everyDays)] : []) } },
                  ]} />}</CardAction>
                </CardHeader>
                <CardContent className="text-sm">
                  {reviewCalls.everyDays ? (
                    <KeyValue items={[
                      ["Cycle", `Every ${reviewCalls.everyDays} days`],
                      ["Counted from", fmtDate(reviewCalls.startDate)],
                      ["Next call", reviewCalls.next ? <Link key="n" href={`/tasks/${reviewCalls.next.id}`} className="font-medium hover:underline">{fmtDateTime(reviewCalls.next.scheduledAt)}</Link> : p.status === "active" ? "Created on the next cycle date within the membership" : "Stopped (patient not active)"],
                      ["Last completed", reviewCalls.lastCompletedAt ? fmtDateTime(reviewCalls.lastCompletedAt) : "—"],
                    ]} />
                  ) : <p className="text-muted-foreground">No regular review calls for this patient.</p>}
                </CardContent>
              </Card>
            )}
            <Card>
              <CardHeader><CardTitle>Contact &amp; demographics</CardTitle>
                <CardAction>{pm["patients.update_admin"] && <FormDialog wide trigger={<Button size="icon-sm" variant="ghost" aria-label="Edit details"><Pencil /></Button>} title="Edit details" action={editAdminForm.bind(null, id)} fields={[
                  { name: "fullName", label: "Full name", required: true, defaultValue: p.fullName }, { name: "phone", label: "Phone", type: "tel", required: true, defaultValue: p.phone ?? "" },
                  { name: "email", label: "Email", type: "email", defaultValue: p.email ?? "" }, { name: "age", label: "Age", type: "number", defaultValue: p.age ? String(p.age) : "" },
                  { name: "dateOfBirth", label: "Date of birth", type: "date", defaultValue: p.dateOfBirth ?? "" }, { name: "gender", label: "Gender", type: "select", defaultValue: p.gender ?? "", options: [{ value: "female", label: "Female" }, { value: "male", label: "Male" }, { value: "other", label: "Other" }] },
                  { name: "city", label: "City", defaultValue: p.city ?? "" }, { name: "state", label: "State", defaultValue: p.state ?? "" },
                  { name: "preferredLanguage", label: "Language", defaultValue: p.preferredLanguage ?? "" }, { name: "occupation", label: "Occupation", defaultValue: p.occupation ?? "" },
                  { name: "emergencyName", label: "Emergency contact", defaultValue: p.emergencyContact?.name ?? "" }, { name: "emergencyRelation", label: "Relation", defaultValue: p.emergencyContact?.relation ?? "" },
                  { name: "emergencyPhone", label: "Emergency phone", defaultValue: p.emergencyContact?.phone ?? "" }, { name: "preferredTime", label: "Preferred contact time", type: "select", defaultValue: p.communicationPrefs.preferredTime ?? "", options: ["Morning", "Afternoon", "Evening"].map((x) => ({ value: x, label: x })) },
                  { name: "channels", label: "Communication channels", type: "multicheck", wide: true, defaultValue: p.communicationPrefs.channels ?? [], options: [{ value: "phone_call", label: "Phone" }, { value: "whatsapp", label: "WhatsApp" }, { value: "video_call", label: "Video" }, { value: "email", label: "Email" }] },
                ]} />}</CardAction>
              </CardHeader>
              <CardContent>
                <KeyValue items={[["Phone", p.phone], ["Email", p.email], ["Age", p.age ? String(p.age) : null], ["Gender", titleCase(p.gender)], ["Location", [p.city, p.state].filter(Boolean).join(", ") || null], ["Language", p.preferredLanguage], ["Channels", (p.communicationPrefs.channels ?? []).map(titleCase).join(", ")], ["Preferred time", p.communicationPrefs.preferredTime ?? null], ["Emergency contact", p.emergencyContact ? `${p.emergencyContact.name ?? ""} (${p.emergencyContact.relation ?? "—"}) ${p.emergencyContact.phone ?? ""}` : null], ["Last contact", fmtRelative(p.lastContactAt)]]} />
              </CardContent>
            </Card>
            {p.clinicalAccess && (
              <Card>
                <CardHeader><CardTitle>Care plan inputs</CardTitle>
                  <CardAction>{pm["patients.update_clinical"] && <FormDialog trigger={<Button size="icon-sm" variant="ghost" aria-label="Edit care plan"><Pencil /></Button>} title="Edit care plan inputs" action={editClinicalForm.bind(null, id)} fields={[
                    { name: "dietaryPreference", label: "Dietary preference", type: "select", defaultValue: p.dietaryPreference ?? "", options: ["vegetarian", "eggetarian", "non-vegetarian", "vegan", "Jain"].map((x) => ({ value: x, label: titleCase(x) })) },
                    { name: "goals", label: "Goals (one per line)", type: "textarea", defaultValue: p.goals.join("\n") },
                    { name: "healthConditions", label: "Relevant health conditions", type: "textarea", defaultValue: p.healthConditions ?? "" },
                    { name: "clinicianNotes", label: "Clinician notes", type: "textarea", defaultValue: p.clinicianNotes ?? "" },
                  ]} />}</CardAction>
                </CardHeader>
                <CardContent className="space-y-3 text-sm">
                  <KeyValue items={[["Dietary preference", titleCase(p.dietaryPreference)]]} />
                  <div><p className="text-xs text-muted-foreground">Goals</p>{p.goals.length ? <ul className="list-disc pl-5">{p.goals.map((g) => <li key={g}>{g}</li>)}</ul> : <p>—</p>}</div>
                  <div><p className="text-xs text-muted-foreground">Health conditions</p><p className="whitespace-pre-wrap">{p.healthConditions ?? "—"}</p></div>
                  <div><p className="text-xs text-muted-foreground">Clinician notes</p><p className="whitespace-pre-wrap">{p.clinicianNotes ?? "—"}</p></div>
                </CardContent>
              </Card>
            )}
            <Card>
              <CardHeader><CardTitle>Consent (DPDP)</CardTitle>
                <CardAction>{pm["patients.update_admin"] && <FormDialog trigger={<Button size="sm" variant="ghost">Record</Button>} title="Record consent" description="Consent records are append-only; the latest record per purpose applies." action={consentForm.bind(null, id)} fields={[
                  { name: "purpose", label: "Purpose", type: "select", required: true, options: [{ value: "care_data_processing", label: "Care data processing" }, { value: "whatsapp_communication", label: "WhatsApp communication" }, { value: "email_communication", label: "Email communication" }, { value: "research", label: "Research (de-identified)" }] },
                  { name: "status", label: "Status", type: "select", required: true, options: [{ value: "granted", label: "Granted" }, { value: "withdrawn", label: "Withdrawn" }, { value: "pending", label: "Pending" }] },
                  { name: "capturedVia", label: "Captured via", type: "select", required: true, options: [{ value: "verbal_recorded", label: "Verbal (recorded call)" }, { value: "signed_form", label: "Signed form" }, { value: "digital_checkbox", label: "Digital acknowledgement" }] },
                  { name: "notes", label: "Notes", type: "textarea" },
                ]} />}</CardAction>
              </CardHeader>
              <CardContent className="space-y-1.5 text-sm">
                {["care_data_processing", "whatsapp_communication", "email_communication", "research"].map((k) => (
                  <div key={k} className="flex items-center justify-between"><span className="text-muted-foreground">{titleCase(k)}</span>{p.consents[k] ? <StatusBadge status={p.consents[k].status} /> : <span className="text-xs text-muted-foreground">not recorded</span>}</div>
                ))}
              </CardContent>
            </Card>
            {(pm["patients.export_data"] || pm["patients.erase"]) && (
              <Card>
                <CardHeader><CardTitle>Data protection</CardTitle><CardDescription>Data principal rights (access &amp; erasure)</CardDescription></CardHeader>
                <CardContent className="flex flex-wrap gap-2">
                  {pm["patients.export_data"] && <Button size="sm" variant="outline" asChild><a href={`/api/patients/${id}/export`}><Download />Export data (JSON)</a></Button>}
                  {pm["patients.erase"] && p.status !== "erased" && <FormDialog destructive trigger={<Button size="sm" variant="outline" className="text-destructive">Anonymise…</Button>} title="Anonymise patient record" description="Removes personal and clinical data permanently and cancels open tasks. De-identified operational and reward history is kept. This cannot be undone." action={eraseForm.bind(null, id)} submitLabel="Anonymise permanently" fields={[{ name: "reason", label: "Legal basis / request reference", type: "textarea", required: true }, { name: "confirm", label: "Type ERASE to confirm", required: true }]} />}
                </CardContent>
              </Card>
            )}
            <Card>
              <CardHeader><CardTitle>Assignment history</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">{p.assignments.map((a) => <div key={a.id}><p className="font-medium">{a.nutritionistName} <span className="text-xs font-normal text-muted-foreground">({a.method})</span></p><p className="text-xs text-muted-foreground">{fmtDate(a.startedAt)} → {a.endedAt ? fmtDate(a.endedAt) : "current"}{a.reason ? ` · ${a.reason}` : ""}</p></div>)}{!p.assignments.length && <p className="text-muted-foreground">Not yet assigned{p.assignmentSlaDueAt ? ` · SLA ${fmtDateTime(p.assignmentSlaDueAt)}` : ""}.</p>}</CardContent>
            </Card>
          </div>
        </div>
      )}

      {tab === "journey" && (journey ? (
        <div className="grid gap-6 xl:grid-cols-3">
          <div className="space-y-6 xl:col-span-2">
            <Card><CardContent className="pt-1"><JourneyProgress s={journey} /></CardContent></Card>
            <Card><CardHeader><CardTitle>Milestones</CardTitle><CardDescription>Generated from template version {journey.version.version}; later template edits do not change this journey.</CardDescription></CardHeader><CardContent><JourneyTimeline s={journey} /></CardContent></Card>
          </div>
          <div className="space-y-6">
            <Card>
              <CardHeader><CardTitle>Care cycles</CardTitle><CardDescription>The relationship never ends automatically at day 90 — repeat, transition or close deliberately.</CardDescription></CardHeader>
              <CardContent className="space-y-3 text-sm">
                {journey.journeys.map((j) => <div key={j.id} className="flex justify-between"><span>Cycle {j.cycleNumber} · {fmtDate(j.startDate)} → {fmtDate(j.endDate)}</span><StatusBadge status={j.status === "active" ? "active" : j.status} /></div>)}
                {pm["journeys.manage"] && (
                  <div className="flex flex-wrap gap-2 border-t pt-3">
                    <FormDialog trigger={<Button size="sm">Start next cycle</Button>} title="Start next care cycle" description="Closes the current cycle and generates the next one with its own tasks and reminders." action={nextCycleForm.bind(null, id)} fields={[
                      { name: "mode", label: "Mode", type: "select", required: true, options: [{ value: "repeat", label: "Repeat the current roadmap" }, { value: "transition", label: "Transition to another care plan" }] },
                      { name: "templateId", label: "Care plan template", type: "select", options: lk.templates.map((t) => ({ value: t.id, label: t.name })), showIf: { field: "mode", equals: "transition" } },
                    ]} />
                    <FormDialog destructive trigger={<Button size="sm" variant="outline">Close cycle</Button>} title="Close the current cycle" description="No new cycle will be generated automatically. Open tasks remain for staff to finish." action={endJourneyForm.bind(null, id)} fields={[{ name: "reason", label: "Reason", type: "textarea", required: true }]} />
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      ) : <EmptyState title="No journey yet" />)}

      {tab === "tasks" && (
        <div className="space-y-8">
          <Section title="Open tasks">{openTasks.length ? <div className="grid gap-3 xl:grid-cols-2">{openTasks.map((t) => <TaskCard key={t.id} task={t} showAssignee />)}</div> : <EmptyState title="No open tasks" />}</Section>
          <Section title="Follow-up & consultation history" description="Every documented contact, including unsuccessful attempts">
            <Card className="py-0"><Table>
              <TableHeader><TableRow><TableHead>When</TableHead><TableHead>Activity</TableHead><TableHead>Method</TableHead><TableHead>Responded</TableHead><TableHead>Employee</TableHead><TableHead className="w-[40%]">Summary · barriers · actions</TableHead></TableRow></TableHeader>
              <TableBody>
                {((out.history ?? []) as { r: typeof followUpRecords.$inferSelect; title: string; employee: string; status: string; onTime: boolean | null }[]).map((h) => (
                  <TableRow key={h.r.id}>
                    <TableCell className="whitespace-nowrap text-xs">{fmtDateTime(h.r.contactAt)}</TableCell>
                    <TableCell><Link href={`/tasks/${h.r.taskId}`} className="font-medium hover:underline">{h.title}</Link><span className="block"><StatusBadge status={h.status} /> {h.onTime === false && <span className="text-xs text-muted-foreground">late</span>}</span></TableCell>
                    <TableCell className="text-xs">{titleCase(h.r.contactMethod)}</TableCell>
                    <TableCell className="text-xs">{h.r.patientResponded ? "Yes" : "No"}</TableCell>
                    <TableCell className="text-xs">{h.employee}</TableCell>
                    <TableCell className="text-xs"><p className="line-clamp-3">{h.r.summary}</p>{h.r.barriers && <p className="text-muted-foreground">Barriers: {h.r.barriers}</p>}{h.r.actionsAgreed && <p className="text-muted-foreground">Agreed: {h.r.actionsAgreed}</p>}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table></Card>
          </Section>
        </div>
      )}

      {tab === "health" && p.clinicalAccess && <HealthTab nowInput={data.defaults.now} id={id} out={out} canRecord={pm["clinical.record"]} canVerify={pm["clinical.verify"]} canMeds={pm["patients.update_clinical"]} disclaimer={data.settings.clinical.disclaimer} />}

      {tab === "documents" && (
        <div className="grid gap-6 xl:grid-cols-3">
          <Card className="xl:col-span-2 py-0">
            <Table>
              <TableHeader><TableRow><TableHead>File</TableHead><TableHead>Category</TableHead><TableHead>Uploaded</TableHead><TableHead>By</TableHead><TableHead /></TableRow></TableHeader>
              <TableBody>
                {((out.documents ?? []) as Awaited<ReturnType<typeof listDocuments>>).map((d) => (
                  <TableRow key={d.d.id}><TableCell className="font-medium"><FileText className="mr-1 inline size-4 text-muted-foreground" />{d.d.fileName}</TableCell><TableCell>{titleCase(d.d.category)}</TableCell><TableCell className="text-xs">{fmtDateTime(d.d.createdAt)}</TableCell><TableCell className="text-xs">{d.uploadedByName}</TableCell><TableCell className="text-right"><Button size="sm" variant="ghost" asChild><a href={`/api/files/${d.d.id}`}><Download />Download</a></Button></TableCell></TableRow>
                ))}
                {!((out.documents ?? []) as unknown[]).length && <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No documents uploaded.</TableCell></TableRow>}
              </TableBody>
            </Table>
          </Card>
          {pm["documents.upload"] && <Card><CardHeader><CardTitle>Upload</CardTitle><CardDescription>Encrypted at rest. PDF, JPG, PNG, WEBP up to 10 MB. Downloads are logged.</CardDescription></CardHeader><CardContent><UploadDocument patientId={id} opsOnly={actor.role === "operations"} /></CardContent></Card>}
        </div>
      )}

      {tab === "notes" && (
        <Card><CardHeader><CardTitle>Internal notes &amp; handovers</CardTitle><CardDescription>Only staff who can access this patient can read these notes; mentions of staff without access are not delivered.</CardDescription></CardHeader>
          <CardContent><CommentThread entityType="patient" entityId={id} patientId={id} allowKinds comments={((out.comments ?? []) as Awaited<ReturnType<typeof listComments>>).map((c) => ({ id: c.c.id, body: c.c.body, kind: c.c.kind, authorName: c.authorName, authorRole: c.authorRole, createdAt: fmtDateTime(c.c.createdAt) }))} /></CardContent>
        </Card>
      )}

      {tab === "activity" && (
        <div className="grid gap-6 xl:grid-cols-2">
          <Card>
            <CardHeader><CardTitle>Escalations</CardTitle></CardHeader>
            <CardContent className="space-y-3 text-sm">
              {((out.escalations ?? []) as (typeof escalations.$inferSelect)[]).map((e) => <Link key={e.id} href={`/escalations?open=${e.id}`} className="block rounded-lg border p-3 hover:bg-muted/40"><div className="flex justify-between gap-2"><span className="font-medium">{titleCase(e.type)}</span><span className="flex gap-1"><StatusBadge status={e.severity} /><StatusBadge status={e.status} /></span></div><p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{e.reason}</p><p className="text-xs text-muted-foreground">{fmtDateTime(e.createdAt)}</p></Link>)}
              {!((out.escalations ?? []) as unknown[]).length && <p className="text-muted-foreground">No escalations.</p>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Audit trail</CardTitle><CardDescription>{actor.role === "super_admin" ? "Every view and change to this record" : "Visible to the Super Admin"}</CardDescription></CardHeader>
            <CardContent>
              <ul className="space-y-2 text-sm">{((out.audit ?? []) as { a: typeof auditLogs.$inferSelect; actorName: string | null }[]).map((a) => <li key={a.a.id} className="border-b pb-2 last:border-0"><p>{a.a.summary}</p><p className="text-xs text-muted-foreground">{a.actorName ?? "System"} · {fmtDateTime(a.a.createdAt)} · {a.a.action}</p></li>)}</ul>
            </CardContent>
          </Card>
        </div>
      )}
    </>
  );
}

function CardAction({ children }: { children: React.ReactNode }) {
  return <div className="col-start-2 row-span-2 row-start-1 self-start justify-self-end">{children}</div>;
}

type Metric = Awaited<ReturnType<typeof metricsForPatient>>[number];

function HealthTab({ id, out, canRecord, canVerify, canMeds, disclaimer, nowInput }: { nowInput: string; id: string; out: Record<string, unknown>; canRecord: boolean; canVerify: boolean; canMeds: boolean; disclaimer: string }) {
  const metrics = (out.metrics ?? []) as Metric[];
  const lifestyle = (out.lifestyle ?? []) as Awaited<ReturnType<typeof lifestyleForPatient>>;
  const meds = (out.medications ?? []) as Awaited<ReturnType<typeof medicationsForPatient>>;
  const series = (types: string[]) => {
    const pts: TrendPoint[] = [];
    for (const m of metrics.filter((x) => types.includes(x.m.metricType))) {
      const v = m.m.unit === "mmol/L" ? Math.round(m.m.value * 18.0182) : m.m.value;
      pts.push({ t: m.m.measuredAt.getTime(), [m.m.metricType]: v, [`${m.m.metricType}_src`]: m.m.source });
    }
    return pts;
  };
  const latest = (t: string) => [...metrics].reverse().find((m) => m.m.metricType === t);
  const metricFields: Field[] = [
    { name: "metricType", label: "Measurement", type: "select", required: true, options: Object.entries(METRIC_META).map(([k, v]) => ({ value: k, label: v.label })) },
    { name: "value", label: "Value (systolic for BP)", type: "number", step: "0.1", required: true },
    { name: "value2", label: "Diastolic (BP only)", type: "number", showIf: { field: "metricType", equals: "blood_pressure" } },
    { name: "unit", label: "Unit", type: "select", required: true, options: ["mg/dL", "mmol/L", "%", "kg", "cm", "mmHg"].map((u) => ({ value: u, label: u })) },
    { name: "measuredAt", label: "Measured at", type: "datetime", required: true, defaultValue: nowInput },
    { name: "source", label: "Source", type: "select", required: true, options: [{ value: "patient_reported", label: "Patient-reported" }, { value: "lab_report", label: "Lab report" }, { value: "clinical_verified", label: "Clinically verified" }] },
    { name: "notes", label: "Notes", type: "textarea" },
  ];
  return (
    <div className="space-y-6">
      <Alert variant="info"><AlertDescription>{disclaimer} Hollow markers = patient-reported; filled = verified clinical or lab record.</AlertDescription></Alert>
      <div className="flex flex-wrap gap-2">
        {canRecord && <FormDialog wide trigger={<Button><Plus />Record reading</Button>} title="Record a reading" description="Clinician-approved thresholds route out-of-range values to a qualified clinician. No automated advice is generated." action={metricForm.bind(null, id)} fields={metricFields} />}
        {canRecord && <FormDialog wide trigger={<Button variant="outline">Lifestyle log</Button>} title="Lifestyle & symptoms log (patient-reported)" action={lifestyleForm.bind(null, id)} fields={[
          { name: "logDate", label: "Date", type: "date", required: true, defaultValue: todayStr() },
          { name: "dietAdherence", label: "Diet adherence (1–5)", type: "select", options: [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) })) },
          { name: "dietNotes", label: "Diet notes", type: "textarea" },
          { name: "activityMinutes", label: "Physical activity (minutes)", type: "number" },
          { name: "sleepHours", label: "Sleep (hours)", type: "number", step: "0.5" },
          { name: "sleepQuality", label: "Sleep quality (1–5)", type: "select", options: [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) })) },
          { name: "activityNotes", label: "Activity notes", type: "textarea" },
          { name: "symptoms", label: "Patient-reported symptoms", type: "textarea", hint: "Record in the patient's words." },
          { name: "symptomConcerning", label: "This symptom is concerning — flag for clinician review", type: "checkbox", wide: true },
          { name: "severity", label: "Severity", type: "select", options: [{ value: "high", label: "High" }, { value: "critical", label: "Critical" }], showIf: { field: "symptomConcerning", equals: true } },
        ]} />}
        {canMeds && <FormDialog wide trigger={<Button variant="outline">Add medication</Button>} title="Record medication (as reported / prescribed)" description="Recorded for care coordination only. Changes must come from the treating physician." action={medicationForm.bind(null, id)} fields={[
          { name: "name", label: "Medication", required: true }, { name: "dosage", label: "Dosage" }, { name: "frequency", label: "Frequency" }, { name: "prescribedBy", label: "Prescribed by" },
          { name: "startDate", label: "Start date", type: "date" }, { name: "source", label: "Source", type: "select", required: true, options: [{ value: "patient_reported", label: "Patient-reported" }, { value: "clinical_verified", label: "Verified from prescription" }] }, { name: "notes", label: "Notes", type: "textarea" },
        ]} />}
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {["hba1c", "fasting_glucose", "post_meal_glucose", "weight"].map((t) => { const l = latest(t); return <Card key={t} className="gap-1 px-4 py-4"><span className="text-xs text-muted-foreground">Latest {METRIC_META[t].label}</span><span className="font-heading text-2xl font-semibold tabular">{l ? `${l.m.value} ${l.m.unit}` : "—"}</span><span className="text-xs text-muted-foreground">{l ? `${fmtDate(l.m.measuredAt)} · ${titleCase(l.m.source)}` : "Not recorded"}</span></Card>; })}
      </div>
      <div className="grid gap-6 xl:grid-cols-2">
        <Card><CardHeader><CardTitle>Glucose (mg/dL)</CardTitle><CardDescription>Fasting and post-meal readings</CardDescription></CardHeader><CardContent>{metrics.some((m) => m.m.metricType.includes("glucose")) ? <TrendChart data={series(["fasting_glucose", "post_meal_glucose"])} series={[{ key: "fasting_glucose", name: "Fasting", color: "var(--series-1)" }, { key: "post_meal_glucose", name: "Post-meal", color: "var(--series-2)" }]} unit="mg/dL" /> : <EmptyState title="No glucose readings" />}</CardContent></Card>
        <Card><CardHeader><CardTitle>HbA1c (%)</CardTitle><CardDescription>Lab values with dates</CardDescription></CardHeader><CardContent>{metrics.some((m) => m.m.metricType === "hba1c") ? <TrendChart data={series(["hba1c"])} series={[{ key: "hba1c", name: "HbA1c", color: "var(--series-1)" }]} unit="%" /> : <EmptyState title="No HbA1c recorded" />}</CardContent></Card>
        <Card><CardHeader><CardTitle>Weight (kg)</CardTitle></CardHeader><CardContent>{metrics.some((m) => m.m.metricType === "weight") ? <TrendChart data={series(["weight"])} series={[{ key: "weight", name: "Weight", color: "var(--series-1)" }]} unit="kg" /> : <EmptyState title="No weight recorded" />}</CardContent></Card>
        <Card>
          <CardHeader><CardTitle>Current medications</CardTitle><CardDescription>As reported / prescribed — never changed by this system</CardDescription></CardHeader>
          <CardContent className="space-y-2 text-sm">
            {meds.map((m) => (
              <div key={m.id} className="flex items-start justify-between gap-2 border-b pb-2 last:border-0">
                <div><p className="font-medium">{m.name}</p><p className="text-xs text-muted-foreground">{[m.dosage, m.frequency, m.prescribedBy && `by ${m.prescribedBy}`].filter(Boolean).join(" · ")} · {titleCase(m.source)}</p></div>
                <div className="flex shrink-0 items-center gap-1">
                  <StatusBadge status={m.status === "active" ? "active" : "cancelled"} label={m.status === "active" ? "Active" : "Stopped by physician"} />
                  {canMeds && m.status === "active" && <FormDialog trigger={<Button size="sm" variant="ghost">Stopped…</Button>} title="Record physician-directed stop" description="Only record a stop that the treating physician instructed." action={medicationStopForm.bind(null, m.id)} fields={[{ name: "note", label: "Physician & date of instruction", type: "textarea", required: true }]} />}
                </div>
              </div>
            ))}
            {!meds.length && <p className="text-muted-foreground">None recorded.</p>}
          </CardContent>
        </Card>
      </div>
      <Card className="py-0">
        <Table>
          <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Measurement</TableHead><TableHead>Value</TableHead><TableHead>Source</TableHead><TableHead>Recorded by</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>
            {[...metrics].reverse().slice(0, 40).map((m) => (
              <TableRow key={m.m.id}>
                <TableCell className="text-xs">{fmtDateTime(m.m.measuredAt)}</TableCell>
                <TableCell>{METRIC_META[m.m.metricType].label}{m.m.isBaseline && <Badge variant="outline" className="ml-1">Baseline</Badge>}</TableCell>
                <TableCell className="tabular">{m.m.value}{m.m.value2 ? `/${m.m.value2}` : ""} {m.m.unit}</TableCell>
                <TableCell><Badge variant={m.m.source === "patient_reported" ? "muted" : "success"}>{m.m.source === "patient_reported" ? "Patient-reported" : m.m.source === "lab_report" ? "Lab report" : "Verified"}</Badge></TableCell>
                <TableCell className="text-xs">{m.recordedByName ?? "—"}</TableCell>
                <TableCell className="text-right">{canVerify && m.m.source === "patient_reported" && <VerifyMetricButton id={m.m.id} />}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      <Card>
        <CardHeader><CardTitle>Lifestyle logs</CardTitle><CardDescription>Patient-reported diet adherence, activity, sleep and symptoms</CardDescription></CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Diet (1–5)</TableHead><TableHead>Activity</TableHead><TableHead>Sleep</TableHead><TableHead>Symptoms</TableHead></TableRow></TableHeader>
            <TableBody>{lifestyle.slice(0, 20).map((l) => <TableRow key={l.id}><TableCell className="text-xs">{fmtDate(l.logDate)}</TableCell><TableCell>{l.dietAdherence ?? "—"}</TableCell><TableCell>{l.activityMinutes ? `${l.activityMinutes} min` : "—"}</TableCell><TableCell>{l.sleepHours ? `${l.sleepHours} h` : "—"}</TableCell><TableCell className="max-w-72 text-xs">{l.symptoms ? <span className={l.symptomConcerning ? "font-medium text-destructive" : ""}>{l.symptoms}</span> : "—"}</TableCell></TableRow>)}</TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
