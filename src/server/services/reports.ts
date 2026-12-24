import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import Papa from "papaparse";
import { asSystem, type Actor, type Tx } from "../db";
import { escalations, patients, payoutRecords, redemptionRequests, taskTypes, tasks, users } from "../db/schema";
import { can, requirePermission } from "../auth/permissions";
import { forbidden, invalid } from "../errors";
import { listPatients } from "./patients";
import { performance } from "./performance";
import { progressForPatients } from "./journeys";
import { ledTeamIds } from "./assignment";
import { getSettings } from "../settings";
import { fmtDate, fmtDateTime } from "@/lib/time";

export const REPORTS = {
  patients: "Patient roster & journey status",
  followups: "Follow-up activity",
  performance: "Employee performance",
  rewards: "Rewards & liability",
  redemptions: "Redemptions & payouts",
  escalations: "Escalations",
} as const;
export type ReportKey = keyof typeof REPORTS;

export type ReportFilters = { from: Date; to: Date; teamId?: string; nutritionistId?: string; planId?: string; phase?: string; status?: string };
export type ReportTable = { title: string; columns: string[]; rows: (string | number)[][]; summary: [string, string][] };

const pct = (n: number | null) => (n === null ? "—" : `${Math.round(n * 100)}%`);
const inr = (paise: number) => `Rs. ${(paise / 100).toLocaleString("en-IN")}`;

export async function buildReport(tx: Tx, actor: Actor, key: ReportKey, f: ReportFilters, now = new Date()): Promise<ReportTable> {
  await requirePermission(tx, actor, "reports.view");
  if (!(key in REPORTS)) throw invalid("Unknown report.");
  let teamId = f.teamId;
  if (actor.role === "team_leader") {
    const led = await ledTeamIds(tx, actor.id);
    if (teamId && !led.includes(teamId)) throw forbidden("You can only report on your own team.");
    teamId = teamId ?? led[0];
  }
  const settings = await getSettings(tx);
  const period = `${fmtDate(f.from)} – ${fmtDate(f.to)}`;

  if (key === "patients") {
    const list = await listPatients(tx, actor, { teamId, nutritionistId: f.nutritionistId, planId: f.planId, phase: f.phase, status: f.status, limit: 5000 }, now);
    const prog = await progressForPatients(tx, list.map((p) => p.id), now);
    return {
      title: REPORTS.patients,
      columns: ["Patient ID", "Name", "Plan", "Membership end", "Nutritionist", "Team", "Phase", "Progress", "Onboarding", "Engagement", "Last contact", "Overdue tasks", "Open escalations"],
      rows: list.map((p) => [p.patientCode, p.fullName, p.planName ?? "", p.membershipEnd ?? "", p.nutritionistName ?? "Unassigned", p.teamName ?? "", prog.get(p.id)?.phase ?? "", pct(prog.get(p.id)?.progress ?? 0), p.onboardingStatus, p.engagementStatus, p.lastContactAt ? fmtDate(p.lastContactAt) : "never", p.overdueCount, p.openEscalations]),
      summary: [["Patients", String(list.length)], ["Unassigned", String(list.filter((p) => !p.nutritionistId).length)], ["With overdue tasks", String(list.filter((p) => p.overdueCount > 0).length)]],
    };
  }

  if (key === "followups") {
    const rows = await tx
      .select({ t: tasks, code: patients.patientCode, assignee: users.fullName, typeName: taskTypes.name })
      .from(tasks)
      .innerJoin(patients, eq(patients.id, tasks.patientId))
      .innerJoin(taskTypes, eq(taskTypes.code, tasks.taskType))
      .leftJoin(users, eq(users.id, tasks.assigneeId))
      .where(and(
        gte(tasks.dueAt, f.from), lt(tasks.dueAt, f.to),
        teamId ? eq(patients.teamId, teamId) : undefined,
        f.nutritionistId ? eq(tasks.assigneeId, f.nutritionistId) : undefined,
        f.status ? eq(tasks.status, f.status as "open") : undefined,
        f.planId ? sql`exists (select 1 from memberships m where m.patient_id = ${patients.id} and m.plan_id = ${f.planId})` : undefined,
      ))
      .orderBy(tasks.dueAt)
      .limit(10000);
    const handled = rows.filter((r) => ["completed", "unsuccessful", "escalated"].includes(r.t.status));
    return {
      title: REPORTS.followups,
      columns: ["Due", "Patient ID", "Task", "Type", "Assignee", "Status", "Outcome", "On time", "Completed at", "Verification"],
      rows: rows.map((r) => [fmtDateTime(r.t.dueAt), r.code, r.t.title, r.typeName, r.assignee ?? "", r.t.status, r.t.outcome ?? "", r.t.onTime === null ? "" : r.t.onTime ? "yes" : "no", r.t.completedAt ? fmtDateTime(r.t.completedAt) : "", r.t.verificationStatus]),
      summary: [["Period", period], ["Tasks due", String(rows.length)], ["Handled", String(handled.length)], ["On time", pct(handled.length ? handled.filter((r) => r.t.onTime).length / rows.length : null)], ["Still open", String(rows.filter((r) => ["open", "in_progress"].includes(r.t.status)).length)]],
    };
  }

  if (key === "performance") {
    const perf = await performance(tx, { from: f.from, to: f.to, teamId, employeeId: f.nutritionistId }, now);
    return {
      title: REPORTS.performance,
      columns: ["Rank", "Employee", "Role", "Team", "Patients", "Tasks due", "Handled", "Completion", "On-time", "Doc quality", "Verified pts", "Reward value", "Score", "Badges"],
      rows: perf.map((p) => [p.rank ?? "—", p.name, p.role, p.teamName ?? "", p.patients, p.dueCount, p.handled, pct(p.completionRate), pct(p.onTimeRate), p.docQuality === null ? "—" : Math.round(p.docQuality), p.verifiedPoints, inr(p.rewardValuePaise), p.composite ?? "insufficient data", p.badges.join(", ")]),
      summary: [["Period", period], ["Employees", String(perf.length)], ["Scoring", "40% on-time, 20% completion, 25% documentation, 15% verification (difficulty-weighted, leave excluded)"]],
    };
  }

  if (!(await can(tx, actor, "rewards.approve_redemptions"))) throw forbidden("Reward reports are restricted to the Super Admin.");

  if (key === "rewards") {
    const res = await asSystem(tx, () =>
      tx.execute<{ name: string; awarded: number; pending_awarded: number; rejected: number; redeemed: number; available: number; reserved: number; pending: number; lifetime: number }>(sql`
        select u.full_name as name,
          coalesce((select sum(points) from point_transactions p where p.employee_id = u.id and p.entry_type in ('award_confirmed','confirm_pending','appeal_award','adjustment') and p.created_at >= ${f.from} and p.created_at < ${f.to}),0)::int as awarded,
          coalesce((select sum(points) from point_transactions p where p.employee_id = u.id and p.entry_type = 'award_pending' and p.created_at >= ${f.from} and p.created_at < ${f.to}),0)::int as pending_awarded,
          coalesce((select sum(points) from point_transactions p where p.employee_id = u.id and p.entry_type = 'reject_pending' and p.created_at >= ${f.from} and p.created_at < ${f.to}),0)::int as rejected,
          coalesce((select sum(points) from point_transactions p where p.employee_id = u.id and p.entry_type = 'redeem' and p.created_at >= ${f.from} and p.created_at < ${f.to}),0)::int as redeemed,
          coalesce(w.available_points,0) as available, coalesce(w.reserved_points,0) as reserved, coalesce(w.pending_points,0) as pending, coalesce(w.lifetime_points,0) as lifetime
        from users u left join employee_wallets w on w.employee_id = u.id
        where u.role <> 'super_admin' ${teamId ? sql`and u.id in (select user_id from employees where team_id = ${teamId})` : sql``}
        order by u.full_name`),
    );
    const pv = settings.rewards.paisePerPoint;
    const tot = res.rows.reduce((a, r) => ({ awarded: a.awarded + r.awarded, redeemed: a.redeemed + r.redeemed, outstanding: a.outstanding + r.available + r.reserved, pending: a.pending + r.pending }), { awarded: 0, redeemed: 0, outstanding: 0, pending: 0 });
    return {
      title: REPORTS.rewards,
      columns: ["Employee", "Confirmed in period", "Provisional in period", "Rejected in period", "Redeemed in period", "Available now", "Reserved now", "Pending now", "Lifetime", "Outstanding value"],
      rows: res.rows.map((r) => [r.name, r.awarded, r.pending_awarded, r.rejected, r.redeemed, r.available, r.reserved, r.pending, r.lifetime, inr((r.available + r.reserved) * pv)]),
      summary: [["Period", period], ["Conversion", `${pv / 100} rupee(s) per point`], ["Points confirmed in period", String(tot.awarded)], ["Value confirmed", inr(tot.awarded * pv)], ["Redeemed (paid) in period", inr(tot.redeemed * pv)], ["Outstanding liability (available + reserved)", inr(tot.outstanding * pv)], ["Pending verification", inr(tot.pending * pv)]],
    };
  }

  if (key === "redemptions") {
    const rows = await asSystem(tx, () =>
      tx
        .select({ r: redemptionRequests, employee: users.fullName, paidRef: payoutRecords.paymentReference, paidAt: payoutRecords.paidAt, method: payoutRecords.method })
        .from(redemptionRequests)
        .innerJoin(users, eq(users.id, redemptionRequests.employeeId))
        .leftJoin(payoutRecords, and(eq(payoutRecords.redemptionId, redemptionRequests.id), eq(payoutRecords.status, "paid")))
        .where(and(gte(redemptionRequests.requestedAt, f.from), lt(redemptionRequests.requestedAt, f.to)))
        .orderBy(desc(redemptionRequests.requestedAt)),
    );
    const paid = rows.filter((r) => r.r.status === "paid");
    return {
      title: REPORTS.redemptions,
      columns: ["Request", "Employee", "Requested", "Points", "Amount", "Rate (paise/pt)", "Status", "Decided", "Paid at", "Method", "Payment reference"],
      rows: rows.map((r) => [r.r.requestCode, r.employee, fmtDateTime(r.r.requestedAt), r.r.points, inr(r.r.amountPaise), r.r.ratePaisePerPoint, r.r.status, r.r.decidedAt ? fmtDateTime(r.r.decidedAt) : "", r.paidAt ? fmtDate(r.paidAt) : "", r.method ?? "", r.paidRef ?? ""]),
      summary: [["Period", period], ["Requests", String(rows.length)], ["Paid", `${paid.length} (${inr(paid.reduce((s, r) => s + r.r.amountPaise, 0))})`], ["Awaiting decision", String(rows.filter((r) => ["requested", "under_review"].includes(r.r.status)).length)]],
    };
  }

  // escalations
  const rows = await tx
    .select({ e: escalations, code: patients.patientCode, owner: users.fullName })
    .from(escalations)
    .leftJoin(patients, eq(patients.id, escalations.patientId))
    .leftJoin(users, eq(users.id, escalations.ownerId))
    .where(and(gte(escalations.createdAt, f.from), lt(escalations.createdAt, f.to), teamId ? eq(patients.teamId, teamId) : undefined))
    .orderBy(desc(escalations.createdAt));
  return {
    title: REPORTS.escalations,
    columns: ["Created", "Type", "Category", "Severity", "Patient ID", "Owner", "Status", "Acknowledged", "Resolved", "Resolution"],
    rows: rows.map((r) => [fmtDateTime(r.e.createdAt), r.e.type, r.e.category, r.e.severity, r.code ?? "", r.owner ?? "", r.e.status, r.e.acknowledgedAt ? fmtDateTime(r.e.acknowledgedAt) : "", r.e.resolvedAt ? fmtDateTime(r.e.resolvedAt) : "", r.e.resolution ?? ""]),
    summary: [["Period", period], ["Escalations", String(rows.length)], ["Open", String(rows.filter((r) => r.e.status !== "resolved").length)], ["Clinical", String(rows.filter((r) => r.e.category === "clinical").length)]],
  };
}

export function toCsv(table: ReportTable) {
  return "﻿" + Papa.unparse({ fields: table.columns, data: table.rows.map((r) => r.map((c) => String(c ?? ""))) });
}

export async function toPdf(table: ReportTable, meta: { orgName: string; generatedBy: string; filtersLabel: string }): Promise<Buffer> {
  const PDFDocument = (await import("pdfkit")).default;
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 32, info: { Title: table.title, Author: meta.orgName } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));
  const navy = "#13254a";
  const emerald = "#0f9f6e";
  const ascii = (s: string) => s.replace(/₹/g, "Rs.").replace(/[–—]/g, "-").replace(/[^\x20-\x7E]/g, "");

  doc.rect(0, 0, doc.page.width, 64).fill(navy);
  doc.fillColor("#ffffff").fontSize(16).font("Helvetica-Bold").text(ascii(table.title), 32, 18);
  doc.fontSize(9).font("Helvetica").text(ascii(`${meta.orgName} - Quantum Care OS`), 32, 40);
  doc.fillColor("#333333").fontSize(8).text(ascii(`Generated ${fmtDateTime(new Date())} by ${meta.generatedBy}. ${meta.filtersLabel}`), 32, 74);
  let y = 92;
  for (const [k, v] of table.summary) {
    doc.font("Helvetica-Bold").fillColor(emerald).text(ascii(`${k}: `), 32, y, { continued: true }).font("Helvetica").fillColor("#222222").text(ascii(v));
    y += 12;
  }
  y += 8;
  const usable = doc.page.width - 64;
  const colW = usable / table.columns.length;
  const header = () => {
    doc.rect(32, y, usable, 16).fill("#e8f5ef");
    doc.fillColor(navy).font("Helvetica-Bold").fontSize(7);
    table.columns.forEach((c, i) => doc.text(ascii(c), 34 + i * colW, y + 4, { width: colW - 4, ellipsis: true, lineBreak: false }));
    y += 18;
  };
  header();
  doc.font("Helvetica").fontSize(7).fillColor("#222222");
  table.rows.forEach((row, ri) => {
    if (y > doc.page.height - 40) {
      doc.addPage();
      y = 32;
      header();
      doc.font("Helvetica").fontSize(7).fillColor("#222222");
    }
    if (ri % 2 === 1) doc.rect(32, y - 2, usable, 13).fill("#f6f7fa").fillColor("#222222");
    row.forEach((c, i) => doc.text(ascii(String(c ?? "")), 34 + i * colW, y, { width: colW - 4, ellipsis: true, lineBreak: false }));
    y += 13;
  });
  if (!table.rows.length) doc.text("No records for the selected filters.", 34, y);
  doc.fontSize(6).fillColor("#888888").text("Confidential - contains personal data. Handle per the organisation's data protection policy.", 32, doc.page.height - 24);
  doc.end();
  return done;
}
