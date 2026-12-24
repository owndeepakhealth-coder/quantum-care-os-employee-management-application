import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { Actor, Tx } from "../db";
import { asSystem } from "../db";
import { consultations, patients, tasks, taskTypes, users } from "../db/schema";
import { randomToken } from "../crypto";

export async function calendarItems(tx: Tx, actor: Actor, from: Date, to: Date, who: "me" | "team" | "all" | string = "me") {
  const assigneeFilter =
    who === "me" ? eq(tasks.assigneeId, actor.id)
    : who === "team" ? sql`${tasks.assigneeId} in (select e.user_id from employees e join teams t on t.id = e.team_id where t.leader_id = ${actor.id}) or ${tasks.assigneeId} = ${actor.id}`
    : who === "all" ? undefined
    : eq(tasks.assigneeId, who);
  return tx
    .select({ id: tasks.id, title: tasks.title, scheduledAt: tasks.scheduledAt, dueAt: tasks.dueAt, status: tasks.status, priority: tasks.priority, taskType: tasks.taskType, typeName: taskTypes.name, category: taskTypes.category, patientName: patients.fullName, patientCode: patients.patientCode, assigneeName: users.fullName })
    .from(tasks)
    .innerJoin(patients, eq(patients.id, tasks.patientId))
    .innerJoin(taskTypes, eq(taskTypes.code, tasks.taskType))
    .leftJoin(users, eq(users.id, tasks.assigneeId))
    .where(and(gte(tasks.scheduledAt, from), lt(tasks.scheduledAt, to), assigneeFilter, inArray(tasks.status, ["open", "in_progress", "completed", "unsuccessful", "escalated"])))
    .orderBy(tasks.scheduledAt)
    .limit(2000);
}

export async function ensureCalendarToken(tx: Tx, actor: Actor, rotate = false) {
  const [u] = await tx.select({ t: users.calendarToken }).from(users).where(eq(users.id, actor.id));
  if (u?.t && !rotate) return u.t;
  const token = randomToken(24);
  await tx.update(users).set({ calendarToken: token }).where(eq(users.id, actor.id));
  return token;
}

function icsEscape(s: string) {
  return s.replace(/\\/g, "\\\\").replace(/;/g, "\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
}
function icsDate(d: Date) {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/**
 * Private ICS feed for calendar apps (e.g. Google Calendar "subscribe by URL").
 * Events contain only the task type and patient ID — never names or clinical details.
 */
export async function icsFeed(tx: Tx, token: string, now = new Date()) {
  if (!token || token.length < 20) return null;
  const [u] = await tx.select().from(users).where(and(eq(users.calendarToken, token), eq(users.isActive, true)));
  if (!u) return null;
  const rows = await asSystem(tx, () =>
    tx
      .select({ id: tasks.id, scheduledAt: tasks.scheduledAt, typeName: taskTypes.name, duration: taskTypes.defaultDurationMinutes, code: patients.patientCode, status: tasks.status })
      .from(tasks)
      .innerJoin(patients, eq(patients.id, tasks.patientId))
      .innerJoin(taskTypes, eq(taskTypes.code, tasks.taskType))
      .where(and(eq(tasks.assigneeId, u.id), gte(tasks.scheduledAt, new Date(now.getTime() - 7 * 86400_000)), lt(tasks.scheduledAt, new Date(now.getTime() + 60 * 86400_000)), inArray(tasks.status, ["open", "in_progress"]))),
  );
  void consultations;
  const base = process.env.APP_URL || "http://localhost:3000";
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Quantum Care OS//EN", "CALSCALE:GREGORIAN", "X-WR-CALNAME:Quantum Care OS – My tasks", "X-WR-TIMEZONE:Asia/Kolkata"];
  for (const r of rows) {
    const end = new Date(r.scheduledAt.getTime() + (r.duration || 20) * 60_000);
    lines.push("BEGIN:VEVENT", `UID:${r.id}@quantum-care-os`, `DTSTAMP:${icsDate(now)}`, `DTSTART:${icsDate(r.scheduledAt)}`, `DTEND:${icsDate(end)}`, `SUMMARY:${icsEscape(`${r.typeName} · ${r.code}`)}`, `URL:${base}/tasks/${r.id}`, `DESCRIPTION:${icsEscape(`Open in Quantum Care OS: ${base}/tasks/${r.id}`)}`, "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n");
}
