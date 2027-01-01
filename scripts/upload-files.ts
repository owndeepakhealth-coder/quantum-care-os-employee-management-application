/**
 * Copies encrypted files from a local storage folder into Supabase Storage, keeping
 * their keys, so documents uploaded on the old server keep working after a move.
 * Files stay encrypted (they are copied byte for byte; the same ENCRYPTION_KEY must be
 * used on the new server). Files already in the bucket are skipped.
 *
 * Usage: npm run files:upload -- ./storage
 * Needs SUPABASE_URL, SUPABASE_SERVICE_KEY and optionally SUPABASE_STORAGE_BUCKET.
 */
import "dotenv/config";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { SupabaseEncryptedStorage } from "../src/server/storage";

async function main() {
  const dir = path.resolve(process.argv[2] || process.env.FILE_STORAGE_DIR || "./storage");
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_KEY");
  const target = new SupabaseEncryptedStorage(SUPABASE_URL, SUPABASE_SERVICE_KEY, process.env.SUPABASE_STORAGE_BUCKET || "patient-files");
  let copied = 0, skipped = 0, failed = 0;
  for (const month of await readdir(dir, { withFileTypes: true })) {
    if (!month.isDirectory()) continue;
    for (const file of await readdir(path.join(dir, month.name), { withFileTypes: true })) {
      if (!file.isFile()) continue;
      const key = `${month.name}/${file.name}`;
      try {
        await target.putRaw(key, await readFile(path.join(dir, key)));
        copied++;
      } catch (e) {
        const msg = (e as Error).message;
        if (/\(409\)|Duplicate|already exists/i.test(msg)) skipped++;
        else { failed++; console.error(`✗ ${key}: ${msg}`); }
      }
    }
  }
  console.log(`✓ Files copied: ${copied}, already there: ${skipped}, failed: ${failed}`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
