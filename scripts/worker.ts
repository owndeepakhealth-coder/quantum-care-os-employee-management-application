/**
 * Long-running background worker: processes reminders, deliveries, escalations and
 * journey continuation every WORKER_INTERVAL_SECONDS (default 60), independent of
 * whether anyone is logged in.  Usage: npm run worker
 */
import "dotenv/config";
import { runTick } from "../src/server/jobs/scheduler";
import { pool } from "../src/server/db";

const interval = Number(process.env.WORKER_INTERVAL_SECONDS || 60) * 1000;
let stopping = false;

async function loop() {
  while (!stopping) {
    const started = Date.now();
    try {
      const res = await runTick(new Date());
      console.log(`[worker] ${new Date().toISOString()} tick`, JSON.stringify(res));
    } catch (e) {
      console.error("[worker] tick failed", e);
    }
    const wait = Math.max(1000, interval - (Date.now() - started));
    await new Promise((r) => setTimeout(r, wait));
  }
  await pool.end();
}

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { stopping = true; console.log("[worker] stopping…"); });
console.log(`[worker] started, interval ${interval / 1000}s`);
loop();
