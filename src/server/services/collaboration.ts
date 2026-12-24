/** Internal notes, task comments, mentions, handovers and staff-to-staff messages. */
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import type { Actor, Tx } from "../db";
import { asSystem } from "../db";
import { comments, conversationParticipants, conversations, messages, patients, users } from "../db/schema";
import { forbidden, invalid, notFound } from "../errors";
import { notify } from "./notifications";

/** Resolves @handles to active staff. */
export async function resolveMentions(tx: Tx, body: string) {
  const handles = [...new Set([...body.matchAll(/@([a-z0-9._-]{2,40})/gi)].map((m) => m[1].toLowerCase()))];
  if (!handles.length) return [];
  return tx.select({ id: users.id, name: users.fullName, handle: users.handle, role: users.role }).from(users).where(and(inArray(users.handle, handles), eq(users.isActive, true)));
}

/** Checks whether a staff member may see a patient (same rules as row-level security). */
export async function userCanSeePatient(tx: Tx, userId: string, patientId: string) {
  const res = await asSystem(tx, () =>
    tx.execute<{ ok: boolean }>(sql`
      select exists (
        select 1 from patients p join users u on u.id = ${userId}
        where p.id = ${patientId} and (
          u.role in ('super_admin','operations')
          or (u.role = 'nutritionist' and p.assigned_nutritionist_id = u.id)
          or (u.role = 'team_leader' and (p.team_id in (select id from teams where leader_id = u.id)
              or p.assigned_nutritionist_id in (select e.user_id from employees e join teams t on t.id = e.team_id where t.leader_id = u.id)
              or p.assigned_nutritionist_id = u.id))
        )) as ok`),
  );
  return res.rows[0]?.ok ?? false;
}

export async function addComment(tx: Tx, actor: Actor, input: { entityType: "patient" | "task" | "escalation"; entityId: string; patientId: string | null; body: string; kind?: "note" | "handover" | "comment" }, now = new Date()) {
  const body = input.body.trim();
  if (body.length < 2) throw invalid("Write a message.");
  if (body.length > 5000) throw invalid("Message is too long.");
  if (input.patientId) {
    const [p] = await tx.select({ id: patients.id }).from(patients).where(eq(patients.id, input.patientId));
    if (!p) throw notFound();
  }
  const mentioned = await resolveMentions(tx, body);
  const allowed: typeof mentioned = [];
  const blocked: string[] = [];
  for (const m of mentioned) {
    if (m.id === actor.id) continue;
    if (!input.patientId || (await userCanSeePatient(tx, m.id, input.patientId))) allowed.push(m);
    else blocked.push(m.name);
  }
  const [c] = await tx
    .insert(comments)
    .values({ entityType: input.entityType, entityId: input.entityId, patientId: input.patientId, authorId: actor.id, kind: input.kind ?? "comment", body, mentions: allowed.map((m) => m.id), createdAt: now })
    .returning();
  const link = input.entityType === "task" ? `/tasks/${input.entityId}` : input.entityType === "escalation" ? `/escalations?open=${input.entityId}` : `/patients/${input.entityId}?tab=notes`;
  for (const m of allowed) {
    await notify(tx, { userId: m.id, category: "mention", title: `${actor.name} mentioned you`, body: body.slice(0, 280), previewText: `${actor.name} mentioned you in an internal note.`, link, patientId: input.patientId, dedupeKey: `mention:${c.id}:${m.id}` }, now);
  }
  return { comment: c, blocked };
}

export async function listComments(tx: Tx, entityType: string, entityId: string) {
  return tx
    .select({ c: comments, authorName: users.fullName, authorRole: users.role })
    .from(comments)
    .innerJoin(users, eq(users.id, comments.authorId))
    .where(and(eq(comments.entityType, entityType), eq(comments.entityId, entityId)))
    .orderBy(desc(comments.createdAt))
    .limit(200);
}

// ── Direct messages ──
export async function startConversation(tx: Tx, actor: Actor, participantIds: string[], title: string | null, firstMessage: string, now = new Date()) {
  const others = [...new Set(participantIds)].filter((id) => id !== actor.id);
  if (!others.length) throw invalid("Choose at least one colleague.");
  if (firstMessage.trim().length < 1) throw invalid("Write a message.");
  if (others.length === 1 && !title) {
    const existing = await tx.execute<{ id: string }>(sql`
      select c.id from conversations c
      where (select count(*) from conversation_participants p where p.conversation_id = c.id) = 2
        and exists (select 1 from conversation_participants p where p.conversation_id = c.id and p.user_id = ${actor.id})
        and exists (select 1 from conversation_participants p where p.conversation_id = c.id and p.user_id = ${others[0]})
      limit 1`);
    if (existing.rows[0]) {
      await sendMessage(tx, actor, existing.rows[0].id, firstMessage, now);
      return existing.rows[0].id;
    }
  }
  const [c] = await tx.insert(conversations).values({ title, createdBy: actor.id, lastMessageAt: now, createdAt: now }).returning();
  await tx.insert(conversationParticipants).values([{ conversationId: c.id, userId: actor.id, lastReadAt: now }, ...others.map((u) => ({ conversationId: c.id, userId: u }))]);
  await sendMessage(tx, actor, c.id, firstMessage, now);
  return c.id;
}

async function assertParticipant(tx: Tx, actor: Actor, conversationId: string) {
  const [p] = await tx.select().from(conversationParticipants).where(and(eq(conversationParticipants.conversationId, conversationId), eq(conversationParticipants.userId, actor.id)));
  if (!p) throw forbidden("You are not part of this conversation.");
}

export async function sendMessage(tx: Tx, actor: Actor, conversationId: string, body: string, now = new Date()) {
  await assertParticipant(tx, actor, conversationId);
  const text = body.trim();
  if (!text) throw invalid("Write a message.");
  if (text.length > 4000) throw invalid("Message is too long.");
  const mentioned = await resolveMentions(tx, text);
  const [m] = await tx.insert(messages).values({ conversationId, senderId: actor.id, body: text, mentions: mentioned.map((x) => x.id), createdAt: now }).returning();
  await tx.update(conversations).set({ lastMessageAt: now }).where(eq(conversations.id, conversationId));
  await tx.update(conversationParticipants).set({ lastReadAt: now }).where(and(eq(conversationParticipants.conversationId, conversationId), eq(conversationParticipants.userId, actor.id)));
  const participants = await tx.select({ userId: conversationParticipants.userId }).from(conversationParticipants).where(eq(conversationParticipants.conversationId, conversationId));
  for (const p of participants) {
    if (p.userId === actor.id) continue;
    await notify(tx, { userId: p.userId, category: "message", title: `Message from ${actor.name}`, body: text.slice(0, 200), previewText: `New message from ${actor.name}.`, link: `/messages?c=${conversationId}`, dedupeKey: `msg:${m.id}:${p.userId}` }, now);
  }
  return m;
}

export async function listConversations(tx: Tx, actor: Actor) {
  const rows = await tx.execute<{ id: string; title: string | null; last_message_at: Date; last_read_at: Date | null; names: string; unread: number; preview: string | null }>(sql`
    select c.id, c.title, c.last_message_at, me.last_read_at,
      (select string_agg(u.full_name, ', ' order by u.full_name) from conversation_participants p join users u on u.id = p.user_id where p.conversation_id = c.id and p.user_id <> ${actor.id}) as names,
      (select count(*)::int from messages m where m.conversation_id = c.id and m.sender_id <> ${actor.id} and (me.last_read_at is null or m.created_at > me.last_read_at)) as unread,
      (select m.body from messages m where m.conversation_id = c.id order by m.created_at desc limit 1) as preview
    from conversations c join conversation_participants me on me.conversation_id = c.id and me.user_id = ${actor.id}
    order by c.last_message_at desc limit 100`);
  return rows.rows;
}

export async function conversationMessages(tx: Tx, actor: Actor, conversationId: string, now = new Date()) {
  await assertParticipant(tx, actor, conversationId);
  const rows = await tx
    .select({ m: messages, senderName: users.fullName })
    .from(messages)
    .innerJoin(users, eq(users.id, messages.senderId))
    .where(eq(messages.conversationId, conversationId))
    .orderBy(messages.createdAt)
    .limit(500);
  const participants = await tx
    .select({ userId: conversationParticipants.userId, lastReadAt: conversationParticipants.lastReadAt, name: users.fullName })
    .from(conversationParticipants)
    .innerJoin(users, eq(users.id, conversationParticipants.userId))
    .where(eq(conversationParticipants.conversationId, conversationId));
  await tx.update(conversationParticipants).set({ lastReadAt: now }).where(and(eq(conversationParticipants.conversationId, conversationId), eq(conversationParticipants.userId, actor.id)));
  return { messages: rows, participants };
}

export async function unreadMessageCount(tx: Tx, actor: Actor) {
  const [r] = await tx
    .select({ c: sql<number>`count(*)::int` })
    .from(messages)
    .innerJoin(conversationParticipants, and(eq(conversationParticipants.conversationId, messages.conversationId), eq(conversationParticipants.userId, actor.id)))
    .where(and(sql`${messages.senderId} <> ${actor.id}`, sql`(${conversationParticipants.lastReadAt} is null or ${messages.createdAt} > ${conversationParticipants.lastReadAt})`));
  void gt;
  return r?.c ?? 0;
}
