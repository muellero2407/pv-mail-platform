/** Freie Textnachricht in einem Gespräch senden und protokollieren (Postfach-Antwort und automatische Antworten). */
import { WA_ERROR_HINT, waWindowOpen } from "@pv/shared";
import { insertEventStmt } from "../lib/events.js";
import { newId } from "../lib/ids.js";
import { WhatsAppError, type WhatsAppClient } from "./client.js";

export type ThreadSendResult =
  | { ok: true; id: string }
  | { ok: false; error: "not_found" | "window_closed" | "no_phone" | "suppressed" }
  | { ok: false; error: "whatsapp_error"; message: string; hint: string | null; id: string };

export async function sendThreadText(
  db: D1Database,
  wa: WhatsAppClient,
  threadId: string,
  text: string,
  by: string,
  kind: "reply" | "auto",
  now: string = new Date().toISOString(),
): Promise<ThreadSendResult> {
  const thread = await db.prepare(`SELECT id, wa_phone, contact_id, last_inbound_at FROM wa_threads WHERE id = ?`).bind(threadId).first<{
    id: string;
    wa_phone: string | null;
    contact_id: string | null;
    last_inbound_at: string | null;
  }>();
  if (!thread) return { ok: false, error: "not_found" };
  if (!waWindowOpen(thread.last_inbound_at, Date.parse(now))) return { ok: false, error: "window_closed" };
  if (!thread.wa_phone) return { ok: false, error: "no_phone" };
  const blocked = await db.prepare(`SELECT reason FROM suppressions WHERE channel = 'whatsapp' AND address = ?`).bind(thread.wa_phone).first();
  if (blocked) return { ok: false, error: "suppressed" };
  const msgId = newId();
  let wamid: string;
  try {
    wamid = await wa.sendText(thread.wa_phone, text);
  } catch (e) {
    const err = e instanceof WhatsAppError ? e : null;
    const message = e instanceof Error ? e.message : String(e);
    await db
      .prepare(
        `INSERT INTO wa_messages (id, thread_id, direction, type, body, status, error_code, error_title, sent_by, created_at, status_at)
         VALUES (?, ?, 'out', 'text', ?, 'failed', ?, ?, ?, ?, ?)`,
      )
      .bind(msgId, threadId, text, err?.code ?? null, message.slice(0, 300), by, now, now)
      .run();
    return { ok: false, error: "whatsapp_error", message, hint: err?.code ? WA_ERROR_HINT[err.code] ?? null : null, id: msgId };
  }
  const prefix = kind === "auto" ? "Automatisch" : "Sie";
  await db.batch([
    db
      .prepare(
        `INSERT INTO wa_messages (id, thread_id, direction, wamid, type, body, status, sent_by, created_at, status_at)
         VALUES (?, ?, 'out', ?, 'text', ?, 'accepted', ?, ?, ?)`,
      )
      .bind(msgId, threadId, wamid, text, by, now, now),
    db
      .prepare(
        `UPDATE wa_threads SET last_message_at = ?, last_preview = ?${kind === "reply" ? ", unread = 0" : ""}, updated_at = ? WHERE id = ?`,
      )
      .bind(now, `${prefix}: ${text.replace(/\s+/g, " ").slice(0, 125)}`, now, threadId),
    insertEventStmt(db, { type: "whatsapp.sent", channel: "whatsapp", contactId: thread.contact_id, data: { threadId, by, kind }, occurredAt: now }),
  ]);
  return { ok: true, id: msgId };
}
