// Visits every main page as each role and reports runtime/server errors.
const { chromium } = require("playwright");
const BASE = process.env.BASE_URL || "http://localhost:3000";
const ROLES = {
  founder: ["/", "/patients", "/patients/new", "/patients/import", "/patients/duplicates", "/journey", "/tasks", "/tasks?tab=overdue", "/tasks?tab=completed", "/calendar", "/notifications", "/notifications?tab=preferences", "/escalations", "/messages", "/performance", "/leaderboard", "/leaderboard?tab=week", "/wallet", "/wallet?tab=ledger", "/team", "/team?tab=employees", "/team?tab=reviews", "/team?tab=leave", "/team?tab=recognition", "/team?tab=appeals", "/team?tab=teams", "/reports", "/reports?tab=followups", "/reports?tab=performance", "/reports?tab=rewards", "/reports?tab=redemptions", "/reports?tab=escalations", "/settings", "/settings?tab=rewards", "/settings?tab=rules", "/settings?tab=journeys", "/settings?tab=tasktypes", "/settings?tab=escalations", "/settings?tab=clinical", "/settings?tab=plans", "/settings?tab=roles", "/settings?tab=integrations", "/settings?tab=audit", "/account"],
  "ananya.rao": ["/", "/patients", "/journey", "/tasks?who=team", "/calendar?who=team", "/escalations", "/performance", "/team", "/team?tab=reviews", "/team?tab=leave", "/reports", "/wallet", "/settings"],
  "priya.sharma": ["/", "/patients", "/journey", "/tasks", "/calendar", "/messages", "/wallet", "/wallet?tab=ledger", "/performance", "/leaderboard", "/settings", "/account", "/escalations"],
  "meera.joshi": ["/", "/patients", "/patients/new", "/patients/duplicates", "/tasks", "/escalations", "/wallet", "/journey"],
};
(async () => {
  const browser = await chromium.launch();
  let failures = 0;
  for (const [user, paths] of Object.entries(ROLES)) {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on("pageerror", (e) => errs.push(`pageerror: ${e.message}`));
    page.on("console", (m) => { if (m.type() === "error" && !/favicon|Download the React DevTools/.test(m.text())) errs.push(`console: ${m.text().slice(0, 200)}`); });
    await page.goto(`${BASE}/login`);
    await page.fill("#email", `${user}@quantumcare.demo`);
    await page.fill("#password", "Demo@2026care");
    await Promise.all([page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60000 }), page.click("button[type=submit]")]);
    for (const p of paths) {
      errs.length = 0;
      const res = await page.goto(BASE + p, { waitUntil: "networkidle", timeout: 120000 });
      const status = res ? res.status() : 0;
      const body = await page.locator("body").innerText();
      const bad = status >= 400 || /Application error|Unhandled Runtime Error|This page could not be found/.test(body || "");
      if (bad || errs.length) { failures++; console.log(`✗ ${user} ${p} [${status}]`, errs.slice(0, 3).join(" | ")); }
      else console.log(`✓ ${user} ${p}`);
    }
    await ctx.close();
  }
  await browser.close();
  console.log(failures ? `${failures} page(s) with problems` : "All pages OK");
  process.exit(failures ? 1 : 0);
})();
