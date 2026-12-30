/**
 * WhatsApp-Webhook (Feld „messages“): eingehende Nachrichten und Status ausgehender Nachrichten.
 * Format laut Meta (Webhooks reference: messages / status), geprüft 2026-12-25:
 *  entry[].changes[].value { metadata.phone_number_id, contacts[] {wa_id?, user_id, profile.name},
 *  messages[] {from?, from_user_id, id, timestamp, type, text.body}, statuses[] {id, status, timestamp, errors[]} }
 * Meta stellt bis zu 7 Tage erneut zu → Nachrichten über wamid entdoppelt.
 */
import { WA_MEDIA_TYPES, WA_TYPE_LABEL, waMediaInfo, waNextStatus, waPhoneCandidates } from "@pv/shared";
import { insertEventStmt } from "../lib/events.js";
import { newId } from "../lib/ids.js";
import { normalizePhone } from "../leads/landingpage.js";

export const WA_MAX_BODY = 3 * 1024 * 1024;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, max = 200): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

export interface WaInbound {
  phoneNumberId: string | null;
  userId: string | null;
  phone: string | null;
  name: string | null;
  wamid: string;
  at: string;
  type: string;
  body: string | null;
  /** Anhang (Bild, Video, Sprachnachricht, Dokument, Sticker): Medien-ID bei Meta, sonst null. */
  media: { id: string; mime: string | null; sha256: string | null; filename: string | null } | null;
  /** Antwort auf eine Nachricht mit Knöpfen: wamid dieser Nachricht (context.id). */
  replyTo?: string | null;
  /** Kennung des gedrückten Knopfs (interaktiv: button_reply.id; Vorlage: button.payload). */
  replyId?: string | null;
}
export interface WaStatus {
  phoneNumberId: string | null;
  wamid: string;
  status: string;
  at: string;
  errorCode: number | null;
  errorTitle: string | null;
}

function tsToIso(v: unknown): string {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : new Date().toISOString();
}

/** Lesbarer Text je Nachrichtenart (nur Text wird vollständig übernommen, Medien nicht heruntergeladen). */
function bodyOf(m: Json, type: string): string | null {
  if (type === "text") return str(obj(m.text)?.body, 4096);
  if (type === "button") return str(obj(m.button)?.text, 500);
  if (type === "interactive") {
    const i = obj(m.interactive);
    return str(obj(i?.button_reply)?.title, 500) ?? str(obj(i?.list_reply)?.title, 500) ?? WA_TYPE_LABEL.interactive!;
  }
  if (type === "reaction") return `Reaktion ${str(obj(m.reaction)?.emoji, 20) ?? ""}`.trim();
  const caption = str(obj(m[type])?.caption, 1000) ?? (type === "document" ? str(obj(m.document)?.filename, 200) : null);
  const label = WA_TYPE_LABEL[type] ?? `Nachricht (${type})`;
  return caption ? `${label}: ${caption}` : label;
}

/** Anhang laut Webhook (image/video/audio/document/sticker: id, mime_type, sha256, filename). */
function mediaOf(m: Json, type: string): WaInbound["media"] {
  if (!(WA_MEDIA_TYPES as readonly string[]).includes(type)) return null;
  const o = obj(m[type]);
  const id = str(o?.id, 100);
  if (!o || !id) return null;
  return { id, mime: str(o.mime_type, 120), sha256: str(o.sha256, 100), filename: str(o.filename, 200) };
}

export function parseWhatsAppWebhook(raw: string): { inbound: WaInbound[]; statuses: WaStatus[] } | null {
  let data: Json | null;
  try {
    data = obj(JSON.parse(raw));
  } catch {
    return null;
  }
  if (!data || data.object !== "whatsapp_business_account") return null;
  const inbound: WaInbound[] = [];
  const statuses: WaStatus[] = [];
  for (const e of arr(data.entry)) {
    for (const ch of arr(obj(e)?.changes)) {
      const change = obj(ch);
      if (change?.field !== "messages") continue;
      const value = obj(change.value);
      if (!value) continue;
      const phoneNumberId = str(obj(value.metadata)?.phone_number_id, 40);
      const contacts = arr(value.contacts).map(obj).filter((x): x is Json => !!x);
      for (const mm of arr(value.messages)) {
        const m = obj(mm);
        const wamid = str(m?.id, 200);
        if (!m || !wamid) continue;
        const userId = str(m.from_user_id, 100);
        const fromPhone = str(m.from, 20);
        const contact = contacts.find((c) => (userId && c.user_id === userId) || (fromPhone && c.wa_id === fromPhone)) ?? contacts[0];
        const type = str(m.type, 30) ?? "unsupported";
        inbound.push({
          phoneNumberId,
          userId: userId ?? str(contact?.user_id, 100),
          phone: normalizePhone(fromPhone ? `+${fromPhone.replace(/^\+/, "")}` : contact?.wa_id ? `+${String(contact.wa_id)}` : null),
          name: str(obj(contact?.profile)?.name, 120),
          wamid,
          at: tsToIso(m.timestamp),
          type,
          body: bodyOf(m, type),
          media: mediaOf(m, type),
          replyTo: str(obj(m.context)?.id, 200),
          replyId:
            type === "interactive"
              ? str(obj(obj(m.interactive)?.button_reply)?.id, 256)
              : type === "button"
                ? str(obj(m.button)?.payload, 256)
                : null,
        });
      }
      for (const ss of arr(value.statuses)) {
        const s = obj(ss);
        const wamid = str(s?.id, 200);
        const status = str(s?.status, 20);
        if (!s || !wamid || !status) continue;
        const err = obj(arr(s.errors)[0]);
        statuses.push({
          phoneNumberId,
          wamid,
          status,
          at: tsToIso(s.timestamp),
          errorCode: typeof err?.code === "number" ? err.code : null,
          errorTitle: str(err?.title, 300),
        });
      }
    }
  }
  return { inbound, statuses };
}

/** Kontakt zur Nummer: eindeutig über die Telefonnummer (verschiedene Schreibweisen), sonst keiner. */
export async function findContactByPhone(db: D1Database, e164: string): Promise<string | null> {
  const cands = waPhoneCandidates(e164);
  const rows = await db
    .prepare(
      `SELECT id FROM contacts WHERE phone IN (${cands.map(() => "?").join(",")}) AND crm_deleted_at IS NULL
       ORDER BY (photovate_id IS NOT NULL) DESC, updated_at DESC LIMIT 2`,
    )
    .bind(...cands)
    .all<{ id: string }>();
  // Mehrere Treffer: Photovate-Kontakt bzw. zuletzt geänderter zuerst; das Team kann im Postfach umstellen.
  return rows.results[0]?.id ?? null;
}

/** Speichert eine eingehende Nachricht; false = schon bekannt (Doppelzustellung). */
export async function storeInbound(db: D1Database, m: WaInbound, nowIso: string): Promise<boolean> {
  const known = await db.prepare(`SELECT 1 AS x FROM wa_messages WHERE wamid = ?`).bind(m.wamid).first();
  if (known) return false;
  let thread = m.userId
    ? await db.prepare(`SELECT id, contact_id, contact_manual, wa_phone FROM wa_threads WHERE wa_user_id = ?`).bind(m.userId).first<ThreadRow>()
    : null;
  if (!thread && m.phone) {
    thread = await db
      .prepare(`SELECT id, contact_id, contact_manual, wa_phone FROM wa_threads WHERE wa_phone = ? ORDER BY updated_at DESC LIMIT 1`)
      .bind(m.phone)
      .first<ThreadRow>();
  }
  let threadId: string;
  if (!thread) {
    threadId = newId();
    const contactId = m.phone ? await findContactByPhone(db, m.phone) : null;
    await db
      .prepare(
        `INSERT INTO wa_threads (id, wa_user_id, wa_phone, profile_name, contact_id, last_inbound_at, last_message_at, last_preview, unread, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'open', ?, ?)`,
      )
      .bind(threadId, m.userId, m.phone, m.name, contactId, m.at, m.at, null, nowIso, nowIso)
      .run();
  } else {
    threadId = thread.id;
    if (!thread.contact_id && !thread.contact_manual && m.phone) {
      const contactId = await findContactByPhone(db, m.phone);
      if (contactId) await db.prepare(`UPDATE wa_threads SET contact_id = ? WHERE id = ?`).bind(contactId, threadId).run();
    }
  }
  const preview = (m.body ?? "").replace(/\s+/g, " ").slice(0, 140);
  const contact = await db.prepare(`SELECT contact_id FROM wa_threads WHERE id = ?`).bind(threadId).first<{ contact_id: string | null }>();
  const res = await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO wa_messages (id, thread_id, direction, wamid, type, body, status, created_at, status_at,
           media_id, media_mime, media_sha256, media_filename, media_status, media_next_at, reply_to, reply_id)
         VALUES (?, ?, 'in', ?, ?, ?, 'received', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        newId(),
        threadId,
        m.wamid,
        m.type,
        m.body,
        m.at,
        m.at,
        m.media?.id ?? null,
        m.media?.mime ?? null,
        m.media?.sha256 ?? null,
        m.media?.filename ?? null,
        // Nicht erlaubte Dateiarten gar nicht erst abholen; abgeholt wird im Admin-Worker (Minuten-Takt).
        m.media ? (waMediaInfo(m.media.mime) ? "pending" : "unsupported") : null,
        m.media ? nowIso : null,
        m.replyTo ?? null,
        m.replyId ?? null,
      ),
    db
      .prepare(
        `UPDATE wa_threads SET
           wa_user_id = coalesce(wa_user_id, ?), wa_phone = coalesce(?, wa_phone), profile_name = coalesce(?, profile_name),
           last_inbound_at = CASE WHEN last_inbound_at IS NULL OR last_inbound_at < ? THEN ? ELSE last_inbound_at END,
           last_message_at = CASE WHEN last_message_at IS NULL OR last_message_at <= ? THEN ? ELSE last_message_at END,
           last_preview = CASE WHEN last_message_at IS NULL OR last_message_at <= ? THEN ? ELSE last_preview END,
           unread = unread + 1, status = 'open', updated_at = ?
         WHERE id = ?`,
      )
      .bind(m.userId, m.phone, m.name, m.at, m.at, m.at, m.at, m.at, preview, nowIso, threadId),
    insertEventStmt(db, { type: "whatsapp.received", channel: "whatsapp", contactId: contact?.contact_id ?? null, data: { threadId, type: m.type }, occurredAt: m.at }),
  ]);
  return (res[0]!.meta.changes ?? 0) > 0;
}

interface ThreadRow {
  id: string;
  contact_id: string | null;
  contact_manual: number;
  wa_phone: string | null;
}

/** Status ausgehender Nachrichten fortschreiben (nie zurückstufen). */
export async function applyStatus(db: D1Database, s: WaStatus): Promise<void> {
  const row = await db.prepare(`SELECT id, status FROM wa_messages WHERE wamid = ? AND direction = 'out'`).bind(s.wamid).first<{ id: string; status: string }>();
  if (!row) return;
  const next = waNextStatus(row.status, s.status);
  if (next === row.status && !(s.status === "failed" && s.errorCode)) return;
  await db
    .prepare(
      `UPDATE wa_messages SET status = ?, status_at = ?, error_code = coalesce(?, error_code), error_title = coalesce(?, error_title) WHERE id = ?`,
    )
    .bind(next, s.at, s.status === "failed" ? s.errorCode : null, s.status === "failed" ? s.errorTitle : null, row.id)
    .run();
}
