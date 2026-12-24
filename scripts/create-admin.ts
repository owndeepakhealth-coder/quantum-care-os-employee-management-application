/**
 * Creates the first Super Admin and seeds default configuration (for production setups
 * that do not load demo data).
 * Usage: npm run create-admin -- --email founder@clinic.in --name "Dr Deepak" --password '<strong password>'
 */
import "dotenv/config";
import { withSystem, pool } from "../src/server/db";
import { users, employees } from "../src/server/db/schema";
import { hashPassword, randomToken } from "../src/server/crypto";
import { seedBaseConfig } from "../src/server/seed/base";
import { validatePasswordStrength } from "../src/server/auth/core";

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const email = arg("email"), name = arg("name"), password = arg("password");
  if (!email || !name || !password) throw new Error("Usage: --email <email> --name <name> --password <password>");
  validatePasswordStrength(password);
  await withSystem(async (tx) => {
    await seedBaseConfig(tx);
    const [u] = await tx.insert(users).values({ email: email.toLowerCase(), fullName: name, handle: email.split("@")[0].toLowerCase().replace(/[^a-z0-9._-]/g, ""), role: "super_admin", passwordHash: await hashPassword(password), calendarToken: randomToken(24) }).returning();
    await tx.insert(employees).values({ userId: u.id, employeeCode: "ADMIN-001", designation: "Founder", isClinician: true, maxPatients: 0, acceptsNewPatients: false });
  });
  console.log(`✓ Super Admin ${email} created and default configuration seeded.`);
  await pool.end();
}
main().catch(async (e) => { console.error(e.message ?? e); await pool.end(); process.exit(1); });
