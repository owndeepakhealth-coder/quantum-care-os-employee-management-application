import "server-only";
import type { Actor } from "./db";
import type { TaskListItem } from "./services/tasks";
import type { TaskCardData } from "@/components/tasks/task-card";

/** Shapes a task row into the serialisable card model used by client components. */
export function toCard(t: TaskListItem, actor: Actor, minSummary?: Map<string, number>): TaskCardData {
  return {
    id: t.id, title: t.title, taskType: t.taskType, typeName: t.typeName, patientId: t.patientId, patientName: t.patientName, patientCode: t.patientCode,
    assigneeRole: t.assigneeRole, minSummaryChars: minSummary?.get(t.taskType), focus: t.focus, status: t.status, priority: t.priority,
    scheduledAt: t.scheduledAt, dueAt: t.dueAt, phase: t.phase, overdue: t.overdue, assigneeName: t.assigneeName, attemptNumber: t.attemptNumber,
    patientNeedsAttention: t.patientNeedsAttention, verificationStatus: t.verificationStatus, source: t.source,
    canAct: t.assigneeId === actor.id || actor.role === "super_admin" || actor.role === "team_leader",
  };
}
