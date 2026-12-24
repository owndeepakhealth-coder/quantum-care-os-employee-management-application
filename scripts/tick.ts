/** Runs one scheduler tick (useful for cron or manual testing). Usage: npm run tick */
import "dotenv/config";
import { runTick } from "../src/server/jobs/scheduler";
import { pool } from "../src/server/db";

runTick(new Date()).then(async (r) => { console.log(JSON.stringify(r, null, 2)); await pool.end(); }).catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
