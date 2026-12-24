import { beforeAll, describe, expect, it } from "vitest";
import { setupWorld, T0, type World } from "./helpers";
import { withActor, withSystem } from "@/server/db";
import { users } from "@/server/db/schema";
import { hashPassword } from "@/server/crypto";
import { LOCK_MINUTES, MAX_FAILED_LOGINS, login, resolveSession } from "@/server/auth/core";
import { listEmployees, unlockEmployee, updateEmployee } from "@/server/services/team";

/** Sign-in behaviour that staff actually see: clear messages, lockout and admin unlock. */
let w: World;
const PASSWORD = "Correct-horse-42";
beforeAll(async () => {
  w = await setupWorld();
  const hash = await hashPassword(PASSWORD);
  await withSystem((tx) => tx.update(users).set({ passwordHash: hash }));
});

const minutes = (n: number) => n * 60_000;

describe("sign-in", () => {
  it("is case-insensitive and ignores surrounding spaces in the email", async () => {
    const { token } = await login("  NutA1@Test.Local ", PASSWORD, {}, T0);
    const actor = await resolveSession(token, T0);
    expect(actor?.id).toBe(w.actors.nutA1.id);
  });

  it("gives a generic message for an unknown email or a wrong password", async () => {
    await expect(login("nobody@test.local", PASSWORD, {}, T0)).rejects.toThrow("Invalid email or password.");
    await expect(login("nutA2@test.local", "wrong-password-1", {}, T0)).rejects.toThrow("Invalid email or password.");
  });

  it(`locks after ${MAX_FAILED_LOGINS} wrong passwords, says for how long, and an admin can unlock it`, async () => {
    const email = "nutB1@test.local";
    for (let i = 1; i < MAX_FAILED_LOGINS; i++) await expect(login(email, `wrong-${i}-password`, {}, T0)).rejects.toThrow("Invalid email or password.");
    await expect(login(email, "wrong-final-password", {}, T0)).rejects.toThrow(new RegExp(`locked — try again in ${LOCK_MINUTES} minutes`));
    // Even the right password is refused while locked, with the remaining time.
    await expect(login(email, PASSWORD, {}, new Date(T0.getTime() + minutes(5)))).rejects.toThrow(/try again in 10 minutes.*unlock/);
    const row = (await withActor(w.actors.admin, (tx) => listEmployees(tx))).find((e) => e.u.id === w.actors.nutB1.id)!;
    expect(row.u.lockedUntil).toBeTruthy();
    // Unlock (Team management → Employees) lets them straight back in.
    await withActor(w.actors.admin, (tx) => unlockEmployee(tx, w.actors.admin, w.actors.nutB1.id, new Date(T0.getTime() + minutes(6))));
    const ok = await login(email, PASSWORD, {}, new Date(T0.getTime() + minutes(6)));
    expect(ok.user.id).toBe(w.actors.nutB1.id);
  });

  it("only Super Admins (team.manage) can unlock accounts", async () => {
    await expect(withActor(w.actors.tlA, (tx) => unlockEmployee(tx, w.actors.tlA, w.actors.nutA1.id))).rejects.toThrow();
  });

  it("explains a deactivated account only after the correct password", async () => {
    await withActor(w.actors.admin, (tx) => updateEmployee(tx, w.actors.admin, { userId: w.actors.nutA2.id, role: "nutritionist", teamId: w.actors.nutA2.teamId, maxPatients: 40, isClinician: false, isOperationsLead: false, acceptsNewPatients: true, isActive: false }));
    await expect(login("nutA2@test.local", "wrong-password-2", {}, T0)).rejects.toThrow("Invalid email or password.");
    await expect(login("nutA2@test.local", PASSWORD, {}, T0)).rejects.toThrow(/deactivated.*contact your administrator/);
  });
});
