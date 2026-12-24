/**
 * Records a narrated video walkthrough of the running app (demo data).
 * Usage: BASE_URL=http://localhost:3000 OUT=/tmp/walkthrough node e2e/walkthrough.cjs
 */
const { chromium } = require("playwright");
const BASE = process.env.BASE_URL || "http://localhost:3000";
const OUT = process.env.OUT || "/tmp/walkthrough";
const W = 1366, H = 820;

async function caption(page, text) {
  await page.evaluate((t) => {
    let el = document.getElementById("__wt_caption");
    if (!el) {
      el = document.createElement("div");
      el.id = "__wt_caption";
      el.style.cssText = "position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:2147483647;max-width:80%;padding:12px 22px;border-radius:14px;background:rgba(13,25,52,.92);color:#fff;font:600 17px/1.4 Inter,system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.35);text-align:center;pointer-events:none";
      document.body.appendChild(el);
    }
    el.textContent = t;
  }, text);
}
const pause = (p, ms) => p.waitForTimeout(ms);
async function scroll(page, px, steps = 8) {
  for (let i = 0; i < steps; i++) { await page.mouse.wheel(0, px / steps); await pause(page, 120); }
}
async function go(page, path, text, hold = 2600) {
  await page.goto(BASE + path, { waitUntil: "networkidle" });
  await caption(page, text);
  await pause(page, hold);
}
async function login(page, email, text) {
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  await caption(page, text);
  await pause(page, 1500);
  await page.type("#email", email, { delay: 25 });
  await page.type("#password", "Demo@2026care", { delay: 25 });
  await Promise.all([page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60000 }), page.click("button[type=submit]")]);
  await page.waitForLoadState("networkidle");
}

async function record(name, fn) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: `${OUT}/${name}`, size: { width: W, height: H } } });
  const page = await ctx.newPage();
  try { await fn(page); } finally {
    await ctx.close();
    await browser.close();
  }
  console.log(`✓ recorded ${name}`);
}

(async () => {
  // ── 1. Founder / Super Admin tour ──
  await record("1-founder-tour", async (page) => {
    await login(page, "founder@quantumcare.demo", "Sign in — the Founder (Super Admin) account");
    await caption(page, "Founder command center: every Quantum patient, follow-up and reward in one place");
    await pause(page, 3500);
    await scroll(page, 520); await caption(page, "Live KPIs: onboarding rate, overdue follow-ups, escalations, reward liability, renewals"); await pause(page, 3000);
    await scroll(page, 700); await caption(page, "Workload distribution and enrollment trend"); await pause(page, 3000);
    await scroll(page, 750); await caption(page, "Quality & punctuality per employee — fair, rate-based, leave excluded"); await pause(page, 3000);
    await scroll(page, 800); await caption(page, "Patients needing attention, reward budget and upcoming renewals"); await pause(page, 3000);
    await go(page, "/patients", "All patients — journey stage, next action, last contact, overdue flags", 3200);
    const card = page.locator("a[href^='/patients/']", { hasText: "Anjali Mukherjee" }).first();
    await card.click(); await page.waitForLoadState("networkidle");
    await caption(page, "Patient profile — membership, consent, pending information, open tasks"); await pause(page, 3200);
    await page.getByRole("tab", { name: "Journey" }).click(); await page.waitForLoadState("networkidle");
    await caption(page, "90-day journey: progress is based on completed milestones, not days elapsed"); await pause(page, 3200);
    await scroll(page, 1400, 14); await caption(page, "Every milestone: completed, due now, upcoming, overdue — with retry attempts"); await pause(page, 2500);
    await page.getByRole("tab", { name: "Health" }).click(); await page.waitForLoadState("networkidle");
    await caption(page, "Health trends — hollow markers = patient-reported, filled = verified lab/clinical values"); await pause(page, 3800);
    await caption(page, "Full follow-up history: method, response, summary, barriers, actions agreed");
    await page.getByRole("tab", { name: "Tasks & follow-ups" }).click(); await page.waitForLoadState("networkidle");
    await scroll(page, 900); await pause(page, 3200);
    await go(page, "/journey", "Journey board — every active patient by phase", 3500);
    await go(page, "/escalations", "Escalations — owner, severity, acknowledgement, actions, resolution", 2500);
    const clin = page.locator("a[href*='/escalations?']", { hasText: "concerning symptom" }).first();
    if (await clin.count()) { await clin.click(); await page.waitForLoadState("networkidle"); await caption(page, "Clinical escalations show the approved protocol — never an automated diagnosis"); await pause(page, 3800); }
    await go(page, "/wallet?tab=approvals", "Redemption approvals — approve, clarify, reject, record payout with reference", 3800);
    await go(page, "/leaderboard", "Leaderboard — fair composite score and recognition badges, no patient data", 3600);
    await go(page, "/reports?tab=redemptions", "Reports with CSV and PDF export (every export is audited)", 3200);
    await go(page, "/settings?tab=journeys", "Settings — journey templates are versioned; edits never rewrite history", 3200);
    await go(page, "/settings?tab=rules", "Reward rules — points, eligibility, caps; each change is a new version", 3200);
    await go(page, "/settings?tab=roles", "Roles & permissions — plus database row-level security per role", 3000);
    await go(page, "/settings?tab=audit", "Immutable audit log — sign-ins, record views, exports and every change", 3200);
  });

  if (process.env.ONLY === "founder") return console.log("done");
  // ── 2. Nutritionist daily workflow ──
  await record("2-nutritionist-workflow", async (page) => {
    await login(page, "priya.sharma@quantumcare.demo", "Sign in — Priya, Nutritionist / Patient Success Manager");
    await caption(page, "Her personal dashboard: today's counts, points and reward balance"); await pause(page, 3500);
    await scroll(page, 450); await caption(page, "Today's priorities — overdue first, then priority, due time and patient needs"); await pause(page, 3500);
    await scroll(page, 900); await caption(page, "Upcoming tasks and her assigned patients"); await pause(page, 3000);
    await go(page, "/wallet", "Wallet before the follow-up", 3000);
    await go(page, "/tasks?tab=upcoming7", "Task list — Start, Complete, Reschedule, Unable to reach, Escalate", 3000);
    const card = page.locator("article").filter({ has: page.getByRole("button", { name: "Complete" }) }).filter({ hasNotText: "comprehensive" }).first();
    await card.scrollIntoViewIfNeeded();
    await caption(page, "Completing a follow-up — a task never closes from a button click alone"); await pause(page, 2200);
    await card.getByRole("button", { name: "Complete" }).click();
    await pause(page, 1200);
    await caption(page, "An outcome record is required: method, time, summary, barriers, actions agreed");
    await page.locator("#summary").type("Reviewed the past week's meals and glucose log with the patient; dinner timing has improved but weekend eating is still a challenge. Agreed on a simple weekend plan.", { delay: 8 });
    await page.locator("#barriers").type("Family functions on weekends", { delay: 15 });
    await page.locator("#actions").type("Walk 15 min after dinner; share Sunday lunch photo", { delay: 15 });
    await page.locator("#duration").fill("22");
    await pause(page, 1500);
    await page.click("button:has-text('Save outcome')");
    await page.locator("[data-sonner-toast]").first().waitFor({ timeout: 30000 });
    await caption(page, "Validated → points awarded instantly (or sent for review if quality checks flag it)");
    await pause(page, 4000);
    await go(page, "/wallet", "Wallet updated — approved points, cash value, request a redemption", 3500);
    await go(page, "/wallet?tab=ledger", "Tamper-evident points ledger — every entry hash-chained", 3500);
    await go(page, "/notifications", "Notification center — reminders, overdue alerts, assignments, rewards", 3200);
    await go(page, "/calendar", "Calendar of her scheduled follow-ups (Asia/Kolkata)", 3200);
    await go(page, "/performance", "Her performance — completion, on-time, documentation quality, badges", 3500);
  });
  console.log("done");
})().catch((e) => { console.error("walkthrough failed:", e); process.exit(1); });
