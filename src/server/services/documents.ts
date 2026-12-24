import { and, desc, eq, isNull } from "drizzle-orm";
import type { Actor, Tx } from "../db";
import { documents, patients, users } from "../db/schema";
import { requirePermission } from "../auth/permissions";
import { forbidden, invalid, notFound } from "../errors";
import { storage } from "../storage";
import { sha256Hex } from "../crypto";
import { audit } from "../audit";

export const ALLOWED_MIME: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
const CATEGORIES = ["lab_report", "consultation_note", "prescription", "diet_plan", "consent_form", "other"] as const;
type Category = (typeof CATEGORIES)[number];

function sniff(buf: Buffer): string | null {
  if (buf.subarray(0, 4).toString() === "%PDF") return "application/pdf";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.subarray(0, 4).toString() === "RIFF" && buf.subarray(8, 12).toString() === "WEBP") return "image/webp";
  return null;
}

export async function uploadDocument(tx: Tx, actor: Actor, input: { patientId: string; taskId?: string | null; category: string; fileName: string; data: Buffer }, now = new Date()) {
  await requirePermission(tx, actor, "documents.upload");
  if (!CATEGORIES.includes(input.category as Category)) throw invalid("Unknown document category.");
  if (actor.role === "operations" && !["consent_form", "other"].includes(input.category)) throw forbidden("Operations can upload consent forms and administrative documents only.");
  const maxBytes = Number(process.env.MAX_UPLOAD_MB || 10) * 1024 * 1024;
  if (input.data.length === 0 || input.data.length > maxBytes) throw invalid(`File must be between 1 byte and ${process.env.MAX_UPLOAD_MB || 10} MB.`);
  const mime = sniff(input.data);
  if (!mime || !ALLOWED_MIME[mime]) throw invalid("Only PDF, JPG, PNG or WEBP files are accepted.");
  const [p] = await tx.select({ id: patients.id, code: patients.patientCode }).from(patients).where(eq(patients.id, input.patientId));
  if (!p) throw notFound();
  const key = await storage().put(input.data);
  const safeName = input.fileName.replace(/[^\w.\- ()]/g, "_").slice(0, 120) || `document.${ALLOWED_MIME[mime]}`;
  const [doc] = await tx
    .insert(documents)
    .values({ patientId: p.id, taskId: input.taskId ?? null, category: input.category as Category, fileName: safeName, mimeType: mime, sizeBytes: input.data.length, storageKey: key, sha256: sha256Hex(input.data), uploadedBy: actor.id, createdAt: now })
    .returning();
  await audit(tx, actor, { action: "document.upload", entityType: "patient", entityId: p.id, summary: `Uploaded ${input.category.replace("_", " ")} "${safeName}" for ${p.code}` });
  return doc;
}

export async function readDocument(tx: Tx, actor: Actor, id: string) {
  const [doc] = await tx.select().from(documents).where(and(eq(documents.id, id), isNull(documents.deletedAt)));
  if (!doc) throw notFound();
  const data = await storage().get(doc.storageKey);
  await audit(tx, actor, { action: "document.download", entityType: "document", entityId: id, summary: `Downloaded "${doc.fileName}"` });
  return { doc, data };
}

export async function listDocuments(tx: Tx, patientId: string) {
  return tx
    .select({ d: documents, uploadedByName: users.fullName })
    .from(documents)
    .leftJoin(users, eq(users.id, documents.uploadedBy))
    .where(and(eq(documents.patientId, patientId), isNull(documents.deletedAt)))
    .orderBy(desc(documents.createdAt));
}
