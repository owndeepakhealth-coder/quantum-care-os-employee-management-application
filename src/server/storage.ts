/**
 * Secure file storage adapter. Default: local disk outside /public, AES-256-GCM
 * encrypted at rest, content-addressed by random key. Replace `LocalEncryptedStorage`
 * with an S3 / Supabase Storage implementation for multi-instance deployments.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { decryptBuffer, encryptBuffer, randomToken } from "./crypto";

export interface FileStorage {
  put(data: Buffer): Promise<string>;
  get(key: string): Promise<Buffer>;
}

class LocalEncryptedStorage implements FileStorage {
  constructor(private dir: string) {}
  async put(data: Buffer) {
    const key = `${new Date().toISOString().slice(0, 7)}/${randomToken(18)}`;
    const full = path.join(this.dir, key);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, encryptBuffer(data), { mode: 0o600 });
    return key;
  }
  async get(key: string) {
    if (!/^[\w-]+\/[\w-]+$/.test(key)) throw new Error("Invalid storage key");
    return decryptBuffer(await readFile(path.join(this.dir, key)));
  }
}

let instance: FileStorage | null = null;
export function storage(): FileStorage {
  instance ??= new LocalEncryptedStorage(path.resolve(/*turbopackIgnore: true*/ process.env.FILE_STORAGE_DIR || "./storage"));
  return instance;
}
