import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createStorage, LocalEncryptedStorage, SupabaseEncryptedStorage } from "@/server/storage";

/**
 * Supabase Storage adapter, exercised against a small local HTTP server that mimics the
 * Storage REST API (upload, no-overwrite, authenticated download).
 */
const objects = new Map<string, Buffer>();
const seen: { method: string; url: string; headers: Record<string, string | string[] | undefined> }[] = [];
let server: Server;
let base = "";

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers });
      if (req.headers.apikey !== "sb_secret_test" && req.headers.apikey !== "eyJlegacy") { res.writeHead(401).end("no key"); return; }
      const up = req.url!.match(/^\/storage\/v1\/object\/patient-files\/(.+)$/);
      const down = req.url!.match(/^\/storage\/v1\/object\/authenticated\/patient-files\/(.+)$/);
      if (req.method === "POST" && up) {
        if (objects.has(up[1])) { res.writeHead(409).end('{"error":"Duplicate"}'); return; }
        objects.set(up[1], Buffer.concat(chunks));
        res.writeHead(200).end("{}");
      } else if (req.method === "GET" && down && objects.has(down[1])) {
        res.writeHead(200, { "content-type": "application/octet-stream" }).end(objects.get(down[1]));
      } else res.writeHead(404).end("not found");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("Supabase file storage", () => {
  it("stores files encrypted and reads them back", async () => {
    const s = new SupabaseEncryptedStorage(`${base}/`, "sb_secret_test", "patient-files");
    const secret = Buffer.from("Lab report for a fictional patient: HbA1c 7.1");
    const key = await s.put(secret);
    expect(key).toMatch(/^\d{4}-\d{2}\/[\w-]+$/);
    const stored = objects.get(key)!;
    expect(stored.includes(secret)).toBe(false);
    expect(await s.get(key)).toEqual(secret);
    const upload = seen.find((r) => r.method === "POST")!;
    expect(upload.headers["x-upsert"]).toBe("false");
    expect(upload.headers.authorization).toBeUndefined();
  });

  it("sends legacy JWT keys as a bearer token too", async () => {
    const s = new SupabaseEncryptedStorage(base, "eyJlegacy", "patient-files");
    const key = await s.put(Buffer.from("x"));
    expect(seen.at(-1)!.headers.authorization).toBe("Bearer eyJlegacy");
    expect((await s.get(key)).toString()).toBe("x");
  });

  it("never overwrites, rejects bad keys and reports failures", async () => {
    const s = new SupabaseEncryptedStorage(base, "sb_secret_test", "patient-files");
    const key = await s.put(Buffer.from("one"));
    await expect(s.putRaw(key, Buffer.from("two"))).rejects.toThrow(/409/);
    await expect(s.get("../etc/passwd")).rejects.toThrow(/Invalid storage key/);
    await expect(s.get("2026-01/missing")).rejects.toThrow(/download failed \(404\)/);
    const wrongKey = new SupabaseEncryptedStorage(base, "wrong", "patient-files");
    await expect(wrongKey.put(Buffer.from("x"))).rejects.toThrow(/401/);
  });

  it("files moved byte for byte from local disk stay readable", async () => {
    const dir = `${process.cwd()}/storage-test-${Date.now()}`;
    const local = new LocalEncryptedStorage(dir);
    const key = await local.put(Buffer.from("moved document"));
    const { readFile, rm } = await import("node:fs/promises");
    const remote = new SupabaseEncryptedStorage(base, "sb_secret_test", "patient-files");
    await remote.putRaw(key, await readFile(`${dir}/${key}`));
    expect((await remote.get(key)).toString()).toBe("moved document");
    await rm(dir, { recursive: true, force: true });
  });

  it("is chosen with FILE_STORAGE=supabase and refuses to start half-configured", () => {
    expect(createStorage({ FILE_STORAGE: "supabase", SUPABASE_URL: base, SUPABASE_SERVICE_KEY: "k" })).toBeInstanceOf(SupabaseEncryptedStorage);
    expect(() => createStorage({ FILE_STORAGE: "supabase" })).toThrow(/needs SUPABASE_URL/);
    expect(createStorage({})).toBeInstanceOf(LocalEncryptedStorage);
  });
});
