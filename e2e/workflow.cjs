/**
 * Browser end-to-end run of the full workflow against a running app with demo data:
 * founder registers a patient → nutritionist completes the welcome contact with an
 * outcome record (points awarded) → nutritionist requests a redemption → founder
 * approves and records the payout → the redemption report shows the payment.
 * Usage: BASE_URL=http://localhost:3000 node e2e/workflow.cjs
 */
const { chromium } = require("playwright");
const BASE = process.env.BASE_URL || "http://localhost:3000";
const SHOTS = __dirname + "/screenshots";
const NAME = `E2E Fictional ${Date.now().toString(36)}`;

async function login(browser, email) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => { throw e; });
  await page.goto(`${BASE}/login`);
  await page.fill("#email", email);
  await page.fill("#password", "Demo@2026care");
  await Promise.all([page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60000 }), page.click("button[type=submit]")]);
  return page;
}
const step = (n, msg) => console.log(`✓ ${n}. ${msg}`);
const toast = async (page, re) => (await page.locator("[data-sonner-toast]").filter({ hasText: re }).first().waitFor({ timeout: 30000 }), (await page.locator("[data-sonner-toast]").allInnerTexts()).join(" | "));

(async () => {
  const browser = await chromium.launch();
  // 1–3. Founder registers a patient and assigns a nutritionist; journey is generated.
  const admin = await login(browser, "founder@quantumcare.demo");
  await admin.goto(`${BASE}/patients/new`, { waitUntil: "networkidle" });
  await admin.fill("#fullName", NAME);
  await admin.fill("#phone", `+91 9${String(Date.now()).slice(-9)}`);
  await admin.fill("#age", "54");
  await admin.selectOption("#nutritionistId", { label: "Kavya Reddy" });
  await admin.selectOption("#careConsent", "granted");
  await admin.fill("#hba1c", "8.2");
  await admin.fill("#fasting", "154");
  await admin.screenshot({ path: `${SHOTS}/wf-01-register.png`, fullPage: true });
  await admin.click("button:has-text('Register patient')");
  await admin.waitForURL(/\/patients\/[0-9a-f-]{36}$/, { timeout: 60000 });
  const patientUrl = admin.url();
  step(1, `Founder registered "${NAME}" → ${patientUrl.split("/").pop()}`);
  await admin.goto(`${patientUrl}?tab=journey`, { waitUntil: "networkidle" });
  const milestones = await admin.locator("ol li").count();
  await admin.screenshot({ path: `${SHOTS}/wf-02-journey.png`, fullPage: true });
  step(2, `Nutritionist assigned (Kavya Reddy) and journey generated with ${milestones} milestones`);

  // 4–8. Nutritionist sees the task, records the outcome, points + wallet update.
  const nut = await login(browser, "kavya.reddy@quantumcare.demo");
  await nut.goto(`${BASE}/notifications`, { waitUntil: "networkidle" });
  if (!(await nut.getByText(`New patient assigned: ${NAME}`).count())) throw new Error("assignment notification missing");
  step(3, "Kavya received the assignment notification");
  await nut.goto(`${BASE}/wallet`, { waitUntil: "networkidle" });
  const before = Number((await nut.locator("text=Available (approved) points").locator("xpath=../..").locator(".font-heading").first().innerText()).replace(/[^0-9]/g, ""));
  await nut.goto(`${BASE}/tasks?tab=upcoming7&q=${encodeURIComponent(NAME)}`, { waitUntil: "networkidle" });
  const card = nut.locator("article", { hasText: "Welcome contact" }).first();
  await card.waitFor();
  step(4, `Task list shows the patient's journey tasks (${await nut.locator("article").count()} in the next 7 days)`);
  await card.getByRole("button", { name: "Complete" }).click();
  await nut.fill("#summary", "Welcomed the patient, explained the 90-day roadmap and agreed on weekday morning calls between 9 and 10 am.");
  await nut.fill("#barriers", "Travels for work twice a month");
  await nut.fill("#actions", "Share the food diary on WhatsApp for the first week");
  await nut.fill("#duration", "20");
  await nut.screenshot({ path: `${SHOTS}/wf-03-outcome.png` });
  await nut.click("button:has-text('Save outcome')");
  const t1 = await toast(nut, /Completed/);
  step(5, `Outcome recorded → toast: "${t1.replace(/\s+/g, " ").slice(0, 90)}"`);
  await nut.goto(`${BASE}/wallet`, { waitUntil: "networkidle" });
  const after = Number((await nut.locator("text=Available (approved) points").locator("xpath=../..").locator(".font-heading").first().innerText()).replace(/[^0-9]/g, ""));
  if (after !== before + 10) throw new Error(`wallet did not update: ${before} → ${after}`);
  step(6, `Wallet updated: ${before} → ${after} approved points`);

  // 9. Redemption request.
  await nut.click("button:has-text('Request redemption')");
  // Minimum redemption (500 points = ₹500) so the run doesn't depend on the demo balance.
  await nut.fill("#fd-amountRupees", "500");
  await nut.fill("#fd-note", "E2E redemption");
  await nut.click("button:has-text('Submit request')");
  await toast(nut, /Redemption requested/);
  await nut.waitForTimeout(800);
  await nut.screenshot({ path: `${SHOTS}/wf-04-wallet.png`, fullPage: true });
  step(7, "Kavya requested a ₹500 redemption (points reserved)");

  // 10. Founder approves and records payout.
  await admin.goto(`${BASE}/wallet?tab=approvals`, { waitUntil: "networkidle" });
  const row = admin.locator("tr", { hasText: "Kavya Reddy" }).filter({ hasText: "Requested" }).first();
  await row.getByRole("button", { name: "Approve" }).click();
  await admin.fill("#fd-note", "Approved in E2E run");
  await admin.locator("[role=dialog] button[type=submit]").click();
  await toast(admin, /Redemption approved/);
  await admin.waitForTimeout(800);
  const row2 = admin.locator("tr", { hasText: "Kavya Reddy" }).filter({ hasText: "Approved" }).first();
  await row2.getByRole("button", { name: "Mark paid" }).click();
  const ref = `UTR-E2E-${Date.now().toString().slice(-6)}`;
  await admin.fill("#fd-paymentReference", ref);
  await admin.locator("[role=dialog] button[type=submit]").click();
  await toast(admin, /Payout recorded/);
  await admin.waitForTimeout(800);
  await admin.screenshot({ path: `${SHOTS}/wf-05-approvals.png`, fullPage: true });
  step(8, `Founder approved and recorded payout ${ref}`);

  // 11. Reports reflect the transaction.
  await admin.goto(`${BASE}/reports?tab=redemptions`, { waitUntil: "networkidle" });
  if (!(await admin.getByText(ref).count())) throw new Error("payout reference not in redemption report");
  await admin.screenshot({ path: `${SHOTS}/wf-06-report.png`, fullPage: true });
  const csv = await admin.request.get(`${BASE}/api/reports/redemptions?format=csv`);
  const pdf = await admin.request.get(`${BASE}/api/reports/redemptions?format=pdf`);
  if (!(await csv.text()).includes(ref)) throw new Error("CSV export missing payout");
  if ((await pdf.body()).subarray(0, 4).toString() !== "%PDF") throw new Error("PDF export invalid");
  step(9, "Redemption report, CSV and PDF exports include the payout");
  await nut.goto(`${BASE}/wallet`, { waitUntil: "networkidle" });
  if (!(await nut.getByText(ref).count())) throw new Error("employee wallet does not show the payment reference");
  step(10, "Kavya's wallet shows the completed payout");
  const verify = await admin.request.get(`${BASE}/api/health`);
  console.log(`\nAll workflow steps passed (health: ${(await verify.json()).status}).`);
  await browser.close();
})().catch((e) => { console.error("✗ E2E failed:", e.message); process.exit(1); });
