/** Verifies every employee's hash-chained points ledger against wallet balances. */
import "dotenv/config";
import { withSystem, pool } from "../src/server/db";
import { verifyLedger } from "../src/server/services/rewards";

withSystem((tx) => verifyLedger(tx)).then(async (r) => {
  console.log(r.ok ? `✓ Ledger intact: ${r.entries} entries across ${r.wallets} wallets` : `✗ Ledger problems:\n${r.problems.join("\n")}`);
  await pool.end();
  process.exit(r.ok ? 0 : 1);
});
