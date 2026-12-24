import { sql } from "drizzle-orm";
import type { Actor, Role, Tx } from "../db";
import { rolePermissions } from "../db/schema";
import { forbidden } from "../errors";

/** Every action permission in the system, grouped for the admin role editor. */
export const PERMISSIONS = {
  "patients.create": "Create patient records",
  "patients.import": "Import patients from CSV",
  "patients.update_admin": "Edit demographic, contact & consent details",
  "patients.update_clinical": "Edit goals, conditions, clinician notes & medications",
  "patients.assign_initial": "Assign a nutritionist to an unassigned patient",
  "patients.reassign_team": "Reassign patients within own team",
  "patients.reassign_any": "Reassign any patient",
  "patients.erase": "Anonymise a patient record (right to erasure)",
  "patients.export_data": "Export a patient's data (right to access)",
  "duplicates.review": "Resolve duplicate patient reviews",
  "journeys.manage": "Start, extend or transition patient journeys",
  "tasks.complete": "Complete assigned tasks and record outcomes",
  "tasks.create_adhoc": "Create ad-hoc follow-up tasks",
  "tasks.reassign": "Reassign tasks within permitted teams",
  "tasks.cancel": "Cancel tasks with a documented reason",
  "tasks.verify": "Approve or reject task evidence",
  "consultations.schedule": "Schedule consultations",
  "clinical.record": "Record health metrics, lifestyle logs & medications",
  "clinical.verify": "Mark records as clinically verified",
  "documents.upload": "Upload patient documents",
  "escalations.view": "View escalations",
  "escalations.manage": "Acknowledge, act on and resolve escalations",
  "rewards.earn": "Earn reward points and hold a wallet",
  "rewards.redeem": "Request cash redemption",
  "rewards.nominate": "Nominate quality recognition",
  "rewards.approve_recognition": "Approve quality recognition",
  "rewards.approve_redemptions": "Approve and record redemption payouts",
  "rewards.adjust": "Make manual ledger adjustments",
  "appeals.decide": "Decide point appeals",
  "performance.view_team": "View team performance",
  "reports.view": "View and export reports",
  "team.manage": "Manage employees and teams",
  "team.approve_leave": "Approve employee leave",
  "settings.manage": "Configure journeys, rewards, SLAs, escalation rules",
  "audit.view": "View the audit history",
  "integrations.manage": "Manage integrations & webhooks",
} as const;

export type Permission = keyof typeof PERMISSIONS;

export const DEFAULT_ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  super_admin: Object.keys(PERMISSIONS) as Permission[],
  team_leader: [
    "patients.update_admin", "patients.update_clinical", "patients.reassign_team", "journeys.manage",
    "tasks.complete", "tasks.create_adhoc", "tasks.reassign", "tasks.verify", "consultations.schedule",
    "clinical.record", "clinical.verify", "documents.upload", "escalations.view", "escalations.manage",
    "rewards.earn", "rewards.redeem", "rewards.nominate", "performance.view_team", "reports.view", "team.approve_leave",
  ],
  nutritionist: [
    "patients.update_clinical", "tasks.complete", "tasks.create_adhoc", "consultations.schedule",
    "clinical.record", "documents.upload", "rewards.earn", "rewards.redeem",
  ],
  operations: [
    "patients.create", "patients.import", "patients.update_admin", "patients.assign_initial", "duplicates.review",
    "tasks.complete", "tasks.create_adhoc", "consultations.schedule", "documents.upload", "escalations.view",
    "rewards.earn", "rewards.redeem",
  ],
};

/** Permissions the Super Admin can never lose (prevents lock-out). */
export const LOCKED_SUPER_ADMIN: Permission[] = ["settings.manage", "team.manage", "audit.view", "rewards.approve_redemptions"];

let cache: { at: number; map: Map<Role, Set<string>> } | null = null;
const TTL_MS = 30_000;

export function invalidatePermissionCache() {
  cache = null;
}

export async function loadPermissions(tx: Tx): Promise<Map<Role, Set<string>>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.map;
  const rows = await tx.select().from(rolePermissions);
  const map = new Map<Role, Set<string>>();
  if (rows.length === 0) {
    for (const [role, perms] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) map.set(role as Role, new Set(perms));
  } else {
    for (const r of rows) {
      if (!map.has(r.role)) map.set(r.role, new Set());
      map.get(r.role)!.add(r.permission);
    }
  }
  for (const p of LOCKED_SUPER_ADMIN) {
    if (!map.has("super_admin")) map.set("super_admin", new Set());
    map.get("super_admin")!.add(p);
  }
  cache = { at: Date.now(), map };
  return map;
}

export async function can(tx: Tx, actor: Actor, perm: Permission): Promise<boolean> {
  const map = await loadPermissions(tx);
  return map.get(actor.role)?.has(perm) ?? false;
}

export async function requirePermission(tx: Tx, actor: Actor, perm: Permission, message?: string) {
  if (!(await can(tx, actor, perm))) throw forbidden(message ?? `Your role does not allow: ${PERMISSIONS[perm]}.`);
}

export async function permissionsFor(tx: Tx, role: Role): Promise<string[]> {
  const map = await loadPermissions(tx);
  return [...(map.get(role) ?? [])];
}

export async function seedRolePermissions(tx: Tx) {
  for (const [role, perms] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
    for (const p of perms) {
      await tx.insert(rolePermissions).values({ role: role as Role, permission: p }).onConflictDoNothing();
    }
  }
  await tx.execute(sql`select 1`);
  invalidatePermissionCache();
}
