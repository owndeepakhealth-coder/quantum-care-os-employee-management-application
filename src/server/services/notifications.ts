import { and, desc, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { asSystem, withSystem, type Actor, type Tx } from "../db";
import { notificationDeliveries, notificationPreferences, notifications, pushSubscriptions } from "../db/schema";
import { sendEmail, sendPush, sendWhatsApp } from "../channels";
import { DEFAULT_TZ, hhmm, zoned, dateStr, addDaysStr } from "@/lib/time";
import { notFound } from "../errors";

export type NotifyInput = {
  userId: string;
  category: (typeof notifications.$inferInsert)["category"];
  title: string;
  body: string;
  previewText: string;
  link?: string | null;
  taskId?: string | null;
  patientId?: string | null;
  priority?: "low" | "normal" | "high" | "urgent";
  dedupeKey: string;
};

export async function getPreferences(tx: Tx, userId: string) {
  const [p] = await tx.select().from(notificationPreferences).where(eq(notificationPreferences.userId, userId));
  return p ?? { userId, push: true, email: false, whatsapp: false, remind24h: true, remind1h: true, remindAtTime: true, quietHoursStart: null, quietHoursEnd: null, updatedAt: new Date() };
}

function quietEnd(now: Date, start: string | null, end: string | null): Date | null {
  if (!start || !end) return null;
  const t = hhmm(now, DEFAULT_TZ);
  const inQuiet = start < end ? t >= start && t < end : t >= start || t < end;
  if (!inQuiet) return null;
  const today = dateStr(now, DEFAULT_TZ);
  let endAt = zoned(today, end, DEFAULT_TZ);
  if (endAt <= now) endAt = zoned(addDaysStr(today, 1), end, DEFAULT_TZ);
  return endAt;
}

/**
 * Creates an in-app notification (idempotent via dedupeKey) and queues external
 * deliveries per the recipient's preferences. Returns null if it already existed.
 */
export async function notify(tx: Tx, input: NotifyInput, now = new Date()) {
  return asSystem(tx, async () => {
    const [n] = await tx
      .insert(notifications)
      .values({
        userId: input.userId,
        category: input.category,
        title: input.title,
        body: input.body,
        previewText: input.previewText,
        link: input.link ?? null,
        taskId: input.taskId ?? null,
        patientId: input.patientId ?? null,
        priority: input.priority ?? "normal",
        dedupeKey: input.dedupeKey,
        createdAt: now,
      })
      .onConflictDoNothing({ target: notifications.dedupeKey })
      .returning();
    if (!n) return null;
    const prefs = await getPreferences(tx, input.userId);
    const deferUntil = quietEnd(now, prefs.quietHoursStart, prefs.quietHoursEnd);
    const urgent = input.priority === "urgent";
    const channels: ("push" | "email" | "whatsapp")[] = [];
    if (prefs.push) channels.push("push");
    if (prefs.email) channels.push("email");
    if (prefs.whatsapp) channels.push("whatsapp");
    for (const channel of channels) {
      await tx
        .insert(notificationDeliveries)
        .values({ notificationId: n.id, channel, nextAttemptAt: urgent || !deferUntil ? now : deferUntil, createdAt: now })
        .onConflictDoNothing();
    }
    return n;
  });
}

export async function notifyMany(tx: Tx, userIds: string[], build: (userId: string) => NotifyInput, now = new Date()) {
  for (const uid of [...new Set(userIds)]) await notify(tx, build(uid), now);
}

/** In-app list: snoozed notifications are hidden until the snooze ends. */
export async function listNotifications(tx: Tx, actor: Actor, opts: { filter?: "all" | "unread"; limit?: number } = {}, now = new Date()) {
  const visible = or(isNull(notifications.snoozedUntil), lte(notifications.snoozedUntil, now));
  return tx
    .select()
    .from(notifications)
    .where(and(eq(notifications.userId, actor.id), visible, opts.filter === "unread" ? eq(notifications.isRead, false) : undefined))
    .orderBy(desc(notifications.createdAt))
    .limit(opts.limit ?? 100);
}

export async function listSnoozed(tx: Tx, actor: Actor, now = new Date()) {
  return tx.select().from(notifications).where(and(eq(notifications.userId, actor.id), gt(notifications.snoozedUntil, now))).orderBy(notifications.snoozedUntil);
}

export async function unreadCount(tx: Tx, actor: Actor, now = new Date()) {
  const [r] = await tx
    .select({ c: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.userId, actor.id), eq(notifications.isRead, false), or(isNull(notifications.snoozedUntil), lte(notifications.snoozedUntil, now))));
  return r?.c ?? 0;
}

export async function markRead(tx: Tx, actor: Actor, ids: string[] | "all") {
  const where = ids === "all" ? eq(notifications.userId, actor.id) : and(eq(notifications.userId, actor.id), inArray(notifications.id, ids));
  await tx.update(notifications).set({ isRead: true, readAt: new Date() }).where(and(where, eq(notifications.isRead, false)));
}

/**
 * Snoozing hides the notification temporarily. It never changes the task: required
 * tasks remain open and keep generating overdue/escalation reminders.
 */
export async function snooze(tx: Tx, actor: Actor, id: string, until: Date) {
  const res = await tx
    .update(notifications)
    .set({ snoozedUntil: until, isRead: false })
    .where(and(eq(notifications.id, id), eq(notifications.userId, actor.id)))
    .returning({ id: notifications.id });
  if (!res.length) throw notFound();
}

export async function savePreferences(tx: Tx, actor: Actor, prefs: Omit<typeof notificationPreferences.$inferInsert, "userId" | "updatedAt">) {
  await tx
    .insert(notificationPreferences)
    .values({ ...prefs, userId: actor.id })
    .onConflictDoUpdate({ target: notificationPreferences.userId, set: { ...prefs, updatedAt: new Date() } });
}

export async function savePushSubscription(tx: Tx, actor: Actor, sub: { endpoint: string; p256dh: string; auth: string; userAgent?: string | null }) {
  await tx
    .insert(pushSubscriptions)
    .values({ userId: actor.id, endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth, userAgent: sub.userAgent ?? null })
    .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { userId: actor.id, p256dh: sub.p256dh, auth: sub.auth } });
}

export async function removePushSubscription(tx: Tx, actor: Actor, endpoint: string) {
  await tx.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, actor.id), eq(pushSubscriptions.endpoint, endpoint)));
}

/**
 * Background job: sends pending external deliveries with retry + exponential backoff.
 * Each delivery is processed in its own transaction with SKIP LOCKED so concurrent
 * workers never double-send.
 */
export async function processDeliveries(now = new Date(), maxAttempts = 5, batch = 100) {
  const due = await withSystem((tx) =>
    tx.select({ id: notificationDeliveries.id }).from(notificationDeliveries).where(and(eq(notificationDeliveries.status, "pending"), lte(notificationDeliveries.nextAttemptAt, now))).limit(batch),
  );
  let processed = 0;
  for (const { id } of due) {
    let failure: string | null = null;
    await withSystem(async (tx) => {
      const rows = await tx.execute<{ id: string; channel: "push" | "email" | "whatsapp"; attempts: number; user_id: string; preview_text: string; link: string | null; category: string }>(sql`
        select d.id, d.channel, d.attempts, n.user_id, n.preview_text, n.link, n.category
        from notification_deliveries d join notifications n on n.id = d.notification_id
        where d.id = ${id} and d.status = 'pending' for update of d skip locked`);
      const d = rows.rows[0];
      if (!d) return;
      const payload = { userId: d.user_id, heading: headingFor(d.category), text: d.preview_text, link: d.link };
      try {
        const res = d.channel === "push" ? await sendPush(tx, payload) : d.channel === "email" ? await sendEmail(tx, payload) : await sendWhatsApp();
        await tx
          .update(notificationDeliveries)
          .set({ status: res.status, attempts: d.attempts + 1, sentAt: res.status === "sent" ? now : null, providerRef: res.ref ?? null, lastError: res.note ?? null })
          .where(eq(notificationDeliveries.id, id));
        processed++;
      } catch (e) {
        failure = String((e as Error).message ?? e).slice(0, 500);
      }
    });
    if (failure) {
      await withSystem(async (tx) => {
        const [d] = await tx.select().from(notificationDeliveries).where(eq(notificationDeliveries.id, id));
        if (!d || d.status !== "pending") return;
        const attempts = d.attempts + 1;
        const giveUp = attempts >= maxAttempts;
        await tx
          .update(notificationDeliveries)
          .set({ attempts, lastError: failure, status: giveUp ? "failed" : "pending", nextAttemptAt: new Date(now.getTime() + Math.min(60, 2 ** attempts) * 60_000) })
          .where(eq(notificationDeliveries.id, id));
      });
    }
  }
  return processed;
}

function headingFor(category: string) {
  switch (category) {
    case "reminder": return "Upcoming task reminder";
    case "overdue": return "Task overdue";
    case "escalation": return "Escalation needs attention";
    case "assignment": return "New assignment";
    case "redemption": return "Reward redemption update";
    case "reward": return "Reward points update";
    case "mention": return "You were mentioned";
    case "message": return "New message";
    default: return "Quantum Care OS";
  }
}
