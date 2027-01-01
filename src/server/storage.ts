/**
 * Secure file storage adapter. Every file is AES-256-GCM encrypted by the app before
 * it is stored, under a random key, so the storage provider only ever sees ciphertext.
 *
 * - Local disk (default): FILE_STORAGE_DIR, outside /public.
 * - Supabase Storage (FILE_STORAGE=supabase): a private bucket, for hosts without a
 *   persistent disk (Render free, Vercel, …). Needs SUPABASE_URL and
 *   SUPABASE_SERVICE_KEY (server-only secret key); bucket from SUPABASE_STORAGE_BUCKET.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { decryptBuffer, encryptBuffer, randomToken } from "./crypto";

export interface FileStorage {
  put(data: Buffer): Promise<string>;
  get(key: string): Promise<Buffer>;
}

const KEY_PATTERN = /^[\w-]+\/[\w-]+$/;
const newKey = () => `${new Date().toISOString().slice(0, 7)}/${randomToken(18)}`;
function checkKey(key: string) {
  if (!KEY_PATTERN.test(key)) throw new Error("Invalid storage key");
}

export class LocalEncryptedStorage implements FileStorage {
  constructor(private dir: string) {}
  async put(data: Buffer) {
    const key = newKey();
    await this.putRaw(key, encryptBuffer(data));
    return key;
  }
  async get(key: string) {
    checkKey(key);
    return decryptBuffer(await readFile(path.join(this.dir, key)));
  }
  /** Writes an already-encrypted blob under an existing key (used when moving files between stores). */
  async putRaw(key: string, encrypted: Buffer) {
    checkKey(key);
    const full = path.join(this.dir, key);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, encrypted, { mode: 0o600 });
  }
}

export class SupabaseEncryptedStorage implements FileStorage {
  private base: string;
  constructor(url: string, private serviceKey: string, private bucket: string, private fetchImpl: typeof fetch = fetch) {
    this.base = `${url.replace(/\/+$/, "")}/storage/v1/object`;
  }
  private headers(extra: Record<string, string> = {}) {
    const h: Record<string, string> = { apikey: this.serviceKey, ...extra };
    // Legacy service_role keys are JWTs and go in Authorization too; new sb_secret_ keys only in apikey.
    if (this.serviceKey.startsWith("eyJ")) h.authorization = `Bearer ${this.serviceKey}`;
    return h;
  }
  async put(data: Buffer) {
    const key = newKey();
    await this.putRaw(key, encryptBuffer(data));
    return key;
  }
  async get(key: string) {
    checkKey(key);
    const res = await this.fetchImpl(`${this.base}/authenticated/${this.bucket}/${key}`, { headers: this.headers() });
    if (!res.ok) throw new Error(`File storage download failed (${res.status})`);
    return decryptBuffer(Buffer.from(await res.arrayBuffer()));
  }
  /** Uploads an already-encrypted blob under an existing key. Never overwrites. */
  async putRaw(key: string, encrypted: Buffer) {
    checkKey(key);
    const res = await this.fetchImpl(`${this.base}/${this.bucket}/${key}`, {
      method: "POST",
      headers: this.headers({ "content-type": "application/octet-stream", "x-upsert": "false" }),
      body: new Uint8Array(encrypted),
    });
    if (!res.ok) throw new Error(`File storage upload failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  }
}

export function createStorage(env: Record<string, string | undefined> = process.env): FileStorage {
  if ((env.FILE_STORAGE ?? "local").toLowerCase() === "supabase") {
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_KEY) {
      throw new Error("FILE_STORAGE=supabase needs SUPABASE_URL and SUPABASE_SERVICE_KEY");
    }
    return new SupabaseEncryptedStorage(env.SUPABASE_URL, env.SUPABASE_SERVICE_KEY, env.SUPABASE_STORAGE_BUCKET || "patient-files");
  }
  return new LocalEncryptedStorage(path.resolve(/*turbopackIgnore: true*/ env.FILE_STORAGE_DIR || "./storage"));
}

let instance: FileStorage | null = null;
export function storage(): FileStorage {
  instance ??= createStorage();
  return instance;
}
