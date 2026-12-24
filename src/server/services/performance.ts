/**
 * Performance & leaderboard.
 *
 * Fairness rules
 *  - Rates, not volume: employees are ranked on a composite of on-time rate, handled
 *    rate, documentation quality and verification pass rate — never raw task count.
 *  - Difficulty: rates are weighted by each task type's difficulty weight.
 *  - Workload: every rate is relative to the tasks actually assigned to the employee.
 *  - Approved leave: tasks due on approved leave days are excluded from denominators.
 *  - Patient availability: documented unsuccessful contacts and escalations count as
 *    handled, so non-response is never penalised.
 *  - No clinical outcome (glucose / HbA1c) is used anywhere in scoring.
 *  - Leaderboards expose aggregates only (no patient data).
 */
import { sql } from "drizzle-orm";
import { asSystem, type Tx } from "../db";
import { getSettings } from "../settings";

export type PerfRow = {
  id: string;
  name: string;
  role: string;
  teamId: string | null;
  teamName: string | null;
  patients: number;
  dueCount: number;
  handled: number;
  completed: number;
  unsuccessful: number;
  onTime: number;
  missedOpen: number;
  completionRate: number | null;
  onTimeRate: number | null;
  docQuality: number | null;
  docRecords: number;
  verificationPassRate: number | null;
  recognitions: number;
  verifiedPoints: number;
  pendingPoints: number;
  rewardValuePaise: number;
  onboarded: number;
  onboardedWithinSla: number;
  composite: number | null;
  sufficientData: boolean;
  rank: number | null;
  badges: string[];
};

export const BADGES = {
  consistency: { name: "Consistency Champion", description: "≥95% on-time with at least 15 tasks due in the period" },
  care_star: { name: "Patient Care Star", description: "Approved quality recognition, or the highest composite score" },
  documentation: { name: "Documentation Excellence", description: "Documentation quality ≥90 across at least 10 records" },
  onboarding: { name: "Onboarding Champion", description: "At least 2 onboardings in the period, all within SLA" },
  followup: { name: "Follow-up Excellence", description: "≥98% of follow-ups handled with at least 10 due" },
} as const;

export async function performance(tx: Tx, opts: { from: Date; to: Date; teamId?: string | null; employeeId?: string | null }, now = new Date()): Promise<PerfRow[]> {
  const settings = await getSettings(tx);
  const end = new Date(Math.min(opts.to.getTime(), now.getTime()));
  const res = await asSystem(tx, () =>
    tx.execute<{
      id: string; name: string; role: string; team_id: string | null; team_name: string | null; patients: number;
      due_count: number; due_w: number; handled: number; handled_w: number; completed: number; unsuccessful: number; ontime: number; ontime_w: number; missed_open: number;
      fu_due: number; fu_handled: number; auto_doc: number | null; doc_records: number; review_doc: number | null; approved: number; rejected: number; recognitions: number;
      verified: number; pending: number; onboarded: number; onboarded_sla: number;
    }>(sql`
    with emp as (
      select u.id, u.full_name as name, u.role::text as role, e.team_id, t.name as team_name
      from users u join employees e on e.user_id = u.id left join teams t on t.id = e.team_id
      where u.is_active and u.role in ('nutritionist','team_leader','operations')
        ${opts.teamId ? sql`and e.team_id = ${opts.teamId}` : sql``}
        ${opts.employeeId ? sql`and u.id = ${opts.employeeId}` : sql``}
    ),
    due as (
      select t.assignee_id, t.status, t.on_time, t.task_type, tt.difficulty_weight::float as w
      from tasks t join task_types tt on tt.code = t.task_type
      where t.on_time_basis_due_at >= ${opts.from} and t.on_time_basis_due_at < ${end}
        and t.status not in ('cancelled','not_applicable') and t.source <> 'adhoc'
        and not exists (select 1 from employee_leaves l where l.employee_id = t.assignee_id and l.status = 'approved'
          and (t.on_time_basis_due_at at time zone 'Asia/Kolkata')::date between l.start_date and l.end_date)
    ),
    agg as (
      select assignee_id as id,
        count(*)::int as due_count, coalesce(sum(w),0)::float as due_w,
        count(*) filter (where status in ('completed','unsuccessful','escalated'))::int as handled,
        coalesce(sum(w) filter (where status in ('completed','unsuccessful','escalated')),0)::float as handled_w,
        count(*) filter (where status = 'completed')::int as completed,
        count(*) filter (where status = 'unsuccessful')::int as unsuccessful,
        count(*) filter (where status in ('completed','unsuccessful','escalated') and on_time)::int as ontime,
        coalesce(sum(w) filter (where status in ('completed','unsuccessful','escalated') and on_time),0)::float as ontime_w,
        count(*) filter (where status in ('open','in_progress'))::int as missed_open,
        count(*) filter (where task_type in ('follow_up','weekly_review','welcome_call'))::int as fu_due,
        count(*) filter (where task_type in ('follow_up','weekly_review','welcome_call') and status in ('completed','unsuccessful','escalated'))::int as fu_handled
      from due group by assignee_id
    ),
    docs as (
      select employee_id as id, avg(completeness_score)::float as auto_doc, count(*)::int as doc_records
      from follow_up_records where outcome = 'completed' and created_at >= ${opts.from} and created_at < ${opts.to} group by employee_id
    ),
    rev as (
      select employee_id as id,
        avg(documentation_score) filter (where documentation_score is not null)::float as review_doc,
        count(*) filter (where review_type = 'evidence_review' and decision = 'approved')::int as approved,
        count(*) filter (where review_type = 'evidence_review' and decision = 'rejected')::int as rejected,
        count(*) filter (where review_type = 'quality_recognition' and decision = 'approved')::int as recognitions
      from quality_reviews where created_at >= ${opts.from} and created_at < ${opts.to} group by employee_id
    ),
    pts as (
      select employee_id as id,
        coalesce(sum(points) filter (where entry_type in ('award_confirmed','confirm_pending','appeal_award')),0)::int as verified,
        coalesce(sum(points) filter (where entry_type = 'award_pending'),0)::int as pending
      from point_transactions where created_at >= ${opts.from} and created_at < ${opts.to} group by employee_id
    ),
    pc as (select assigned_nutritionist_id as id, count(*)::int as patients from patients where status = 'active' group by 1),
    onb as (
      select assigned_nutritionist_id as id, count(*)::int as onboarded,
        count(*) filter (where onboarding_completed_at <= onboarding_sla_due_at)::int as onboarded_sla
      from patients where onboarding_completed_at >= ${opts.from} and onboarding_completed_at < ${opts.to} group by 1
    )
    select emp.*, coalesce(pc.patients,0) as patients,
      coalesce(agg.due_count,0) as due_count, coalesce(agg.due_w,0) as due_w, coalesce(agg.handled,0) as handled, coalesce(agg.handled_w,0) as handled_w,
      coalesce(agg.completed,0) as completed, coalesce(agg.unsuccessful,0) as unsuccessful, coalesce(agg.ontime,0) as ontime, coalesce(agg.ontime_w,0) as ontime_w,
      coalesce(agg.missed_open,0) as missed_open, coalesce(agg.fu_due,0) as fu_due, coalesce(agg.fu_handled,0) as fu_handled,
      docs.auto_doc, coalesce(docs.doc_records,0) as doc_records, rev.review_doc, coalesce(rev.approved,0) as approved, coalesce(rev.rejected,0) as rejected,
      coalesce(rev.recognitions,0) as recognitions, coalesce(pts.verified,0) as verified, coalesce(pts.pending,0) as pending,
      coalesce(onb.onboarded,0) as onboarded, coalesce(onb.onboarded_sla,0) as onboarded_sla
    from emp left join agg on agg.id = emp.id left join docs on docs.id = emp.id left join rev on rev.id = emp.id
      left join pts on pts.id = emp.id left join pc on pc.id = emp.id left join onb on onb.id = emp.id
    order by emp.name`),
  );
  const rows: PerfRow[] = res.rows.map((r) => {
    const completionRate = r.due_w > 0 ? r.handled_w / r.due_w : null;
    const onTimeRate = r.due_w > 0 ? r.ontime_w / r.due_w : null;
    const docQuality = r.auto_doc === null ? null : r.review_doc ? 0.7 * r.auto_doc + 0.3 * (r.review_doc * 20) : r.auto_doc;
    const reviewed = r.approved + r.rejected;
    const verificationPassRate = reviewed ? r.approved / reviewed : null;
    const sufficientData = r.due_count >= 5;
    const composite = sufficientData && onTimeRate !== null && completionRate !== null
      ? Math.round(1000 * (0.4 * onTimeRate + 0.2 * completionRate + 0.25 * ((docQuality ?? 70) / 100) + 0.15 * (verificationPassRate ?? 1))) / 10
      : null;
    const badges: string[] = [];
    if (onTimeRate !== null && onTimeRate >= 0.95 && r.due_count >= 15) badges.push("consistency");
    if (r.recognitions > 0) badges.push("care_star");
    if (docQuality !== null && docQuality >= 90 && r.doc_records >= 10) badges.push("documentation");
    if (r.onboarded >= 2 && r.onboarded === r.onboarded_sla) badges.push("onboarding");
    if (r.fu_due >= 10 && r.fu_handled / r.fu_due >= 0.98) badges.push("followup");
    return {
      id: r.id, name: r.name, role: r.role, teamId: r.team_id, teamName: r.team_name, patients: r.patients,
      dueCount: r.due_count, handled: r.handled, completed: r.completed, unsuccessful: r.unsuccessful, onTime: r.ontime, missedOpen: r.missed_open,
      completionRate, onTimeRate, docQuality, docRecords: r.doc_records, verificationPassRate, recognitions: r.recognitions,
      verifiedPoints: r.verified, pendingPoints: r.pending, rewardValuePaise: r.verified * settings.rewards.paisePerPoint,
      onboarded: r.onboarded, onboardedWithinSla: r.onboarded_sla, composite, sufficientData, rank: null, badges,
    };
  });
  const ranked = rows.filter((r) => r.composite !== null).sort((a, b) => b.composite! - a.composite! || (b.onTimeRate ?? 0) - (a.onTimeRate ?? 0));
  ranked.forEach((r, i) => (r.rank = i + 1));
  if (ranked[0] && !ranked[0].badges.includes("care_star")) ranked[0].badges.push("care_star");
  return [...ranked, ...rows.filter((r) => r.composite === null)];
}

/** Daily completion series for one employee (charts). */
export async function dailySeries(tx: Tx, employeeId: string, from: Date, to: Date) {
  const res = await tx.execute<{ day: string; due: number; handled: number; ontime: number }>(sql`
    select to_char((on_time_basis_due_at at time zone 'Asia/Kolkata')::date, 'YYYY-MM-DD') as day,
      count(*)::int as due,
      count(*) filter (where status in ('completed','unsuccessful','escalated'))::int as handled,
      count(*) filter (where status in ('completed','unsuccessful','escalated') and on_time)::int as ontime
    from tasks where assignee_id = ${employeeId} and on_time_basis_due_at >= ${from} and on_time_basis_due_at < ${to}
      and status not in ('cancelled','not_applicable') and source <> 'adhoc'
    group by 1 order by 1`);
  return res.rows;
}
