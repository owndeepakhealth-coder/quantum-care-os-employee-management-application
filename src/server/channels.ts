/**
 * Outbound delivery adapters. Each adapter reports whether it is configured; an
 * unconfigured channel results in a "skipped" delivery log (never a fake "sent").
 * Payloads contain only generic preview text — no patient names or clinical data.
 */
import { eq } from "drizzle-orm";
import type { Tx } from "./db";
import { pushSubscriptions, users } from "./db/schema";

export type DeliveryPayload = { userId: string; heading: string; text: string; link: string | null };
export type DeliveryResult = { status: "sent" | "skipped"; ref?: string; note?: string };

export function pushConfigured() {
  return Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}
export function emailConfigured() {
  return Boolean(process.env.SMTP_HOST);
}
export function whatsappConfigured() {
  // Placeholder: WhatsApp Business API delivery is not implemented in this version.
  return false;
}

export async function sendPush(tx: Tx, p: DeliveryPayload): Promise<DeliveryResult> {
  if (!pushConfigured()) return { status: "skipped", note: "Browser push not configured (VAPID keys missing)" };
  const subs = await tx.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, p.userId));
  if (subs.length === 0) return { status: "skipped", note: "User has not enabled browser push on any device" };
  const webpush = (await import("web-push")).default;
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:admin@example.com", process.env.VAPID_PUBLIC_KEY!, process.env.VAPID_PRIVATE_KEY!);
  let sent = 0;
  const errors: string[] = [];
  for (const s of subs) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify({ title: p.heading, body: p.text, url: p.link ?? "/notifications" }),
        { TTL: 3600, urgency: "high" },
      );
      sent++;
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        await tx.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id));
      } else {
        errors.push(String((e as Error).message ?? e));
      }
    }
  }
  if (sent === 0 && errors.length) throw new Error(`Push failed: ${errors[0]}`);
  if (sent === 0) return { status: "skipped", note: "All push subscriptions expired" };
  return { status: "sent", ref: `${sent} device(s)` };
}

export async function sendEmail(tx: Tx, p: DeliveryPayload): Promise<DeliveryResult> {
  if (!emailConfigured()) return { status: "skipped", note: "SMTP not configured" };
  const [u] = await tx.select({ email: users.email }).from(users).where(eq(users.id, p.userId));
  if (!u) return { status: "skipped", note: "User not found" };
  const nodemailer = (await import("nodemailer")).default;
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: Number(process.env.SMTP_PORT) === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined,
  });
  const url = `${process.env.APP_URL || "http://localhost:3000"}${p.link ?? "/notifications"}`;
  const info = await transport.sendMail({
    from: process.env.SMTP_FROM,
    to: u.email,
    subject: `[Quantum Care OS] ${p.heading}`,
    text: `${p.text}\n\nOpen: ${url}\n\nSign in to view details. Patient information is never included in emails.`,
  });
  return { status: "sent", ref: info.messageId };
}

export async function sendWhatsApp(): Promise<DeliveryResult> {
  return { status: "skipped", note: "WhatsApp Business API integration is a placeholder and not live" };
}
