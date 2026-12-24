import { and, eq, inArray } from "drizzle-orm";
import type { Tx } from "../db";
import { employees, journeyTemplates, membershipPlans, teams, users } from "../db/schema";

export async function lookups(tx: Tx) {
  const [teamRows, staff, plans, templates] = await Promise.all([
    tx.select({ id: teams.id, name: teams.name, leaderId: teams.leaderId }).from(teams).orderBy(teams.name),
    tx.select({ id: users.id, name: users.fullName, role: users.role, teamId: employees.teamId, handle: users.handle }).from(users).leftJoin(employees, eq(employees.userId, users.id)).where(eq(users.isActive, true)).orderBy(users.fullName),
    tx.select({ id: membershipPlans.id, name: membershipPlans.name, code: membershipPlans.code, durationMonths: membershipPlans.durationMonths, isActive: membershipPlans.isActive }).from(membershipPlans).orderBy(membershipPlans.durationMonths),
    tx.select({ id: journeyTemplates.id, name: journeyTemplates.name, code: journeyTemplates.code }).from(journeyTemplates).where(eq(journeyTemplates.isActive, true)).orderBy(journeyTemplates.name),
  ]);
  return { teams: teamRows, staff, nutritionists: staff.filter((s) => s.role === "nutritionist" || s.role === "team_leader"), plans, templates };
}
export type Lookups = Awaited<ReturnType<typeof lookups>>;
export { and, inArray };
