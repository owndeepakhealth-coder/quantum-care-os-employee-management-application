const { chromium } = require("playwright");
(async () => {
const [,, email, ...paths] = process.argv;

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
await page.goto("http://localhost:3000/login");
await page.fill("#email", email);
await page.fill("#password", "Demo@2026care");
await Promise.all([page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60000 }), page.click("button[type=submit]")]);
for (const p of paths) {
  await page.goto("http://localhost:3000" + p, { waitUntil: "networkidle", timeout: 120000 });
  const name = (email.split("@")[0] + p.replace(/[^a-z0-9]+/gi, "_")).slice(0, 80);
  await page.screenshot({ path: require("path").join(__dirname, "screenshots", `${name}.png`), fullPage: true });
  const h1 = await page.locator("h1").first().textContent().catch(() => null);
  console.log(p, "→", page.url(), "| h1:", h1);
}
console.log("errors:", errors.slice(0, 10));
await browser.close();
})();
