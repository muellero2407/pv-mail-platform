/**
 * WhatsApp-Einwilligung (Opt-in) – Doppel-Opt-in wie beim Newsletter.
 *
 * Wege zur Einwilligung:
 *  1. Häkchen im Formular → Bitte um Bestätigung als Vorlage mit Knöpfen „Ja, gerne“/„Nein danke“ (Takt, Admin-Worker).
 *  2. „Zustimmung erfragen“ im laufenden Chat → Nachricht mit Antwort-Knöpfen (kostenlos im 24-Stunden-Fenster),
 *     sonst Bestätigungsvorlage.
 *  3. WhatsApp-Link mit vorbereitetem Text (Bestandskunden) → schickt jemand genau diesen Text, gilt das als Einwilligung.
 *  4. Vermerk des Teams (Telefon, persönlich, Papier, E-Mail) mit Notiz.
 * „Stopp“ (ganze Nachricht) widerruft und setzt die Nummer auf die WhatsApp-Sperrliste.
 *
 * Eingehende Nachrichten speichert der Public-Worker; ausgewertet wird hier im Minuten-Takt (Lesemarke rowid),
 * weil nur der Admin-Worker senden darf (Dank/Bestätigung an den Kunden).
 */
import {
  DEFAULT_WA_CONSENT,
  isWaStopWord,
  normalizeWaConsentSettings,
  waLikelyMobile,
  waTextKey,
  waWindowOpen,
  type WaConsentMethod,
  type WaConsentSettings,
  type WaConsentStatus,
} from "@pv/shared";
import type { Env } from "../env.js";
import { normalizePhone } from "../leads/landingpage.js";
import { insertEventStmt } from "../lib/events.js";
import { newId } from "../lib/ids.js";
import { WhatsAppClient, WhatsAppError, loadWhatsAppSettings, whatsAppConfig, type FetchLike } from "./client.js";
import { WA_AUTO_SENDER } from "./icebreakers.js";
import { sendThreadText } from "./send.js";
import { ensureThreadForContact, findTemplate, sendTemplateToThread } from "./templates.js";

const KEY = "wa_consent";
const CURSOR_KEY = "wa_consent_cursor";
const SEND_PER_TICK = 5;
const MAX_ATTEMPTS = 6;
/** Knopf-Kennungen der Chat-Frage (interaktive Knöpfe). */
export const CONSENT_YES_ID = "mc-consent-yes";
export const CONSENT_NO_ID = "mc-consent-no";

export async function loadWaConsentSettings(db: D1Database): Promise<WaConsentSettings> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(KEY).first<{ value: string }>();
  if (!row) return DEFAULT_WA_CONSENT;
  try {
    return normalizeWaConsentSettings(JSON.parse(row.value));
  } catch {
    return DEFAULT_WA_CONSENT;
  }
}

export async function saveWaConsentSettings(db: D1Database, s: WaConsentSettings, by: string, now: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .bind(KEY, JSON.stringify(s), now, by)
    .run();
}

async function setSetting(db: D1Database, key: string, value: string, now: string) {
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, 'system')
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(key, value, now)
    .run();
}

/**
 * Einwilligung am Gespräch setzen (granted/declined/revoked) – mit Verlauf in consents (wenn Kontakt) und Ereignis.
 * granted entfernt eine frühere „Stopp“-Sperre (wie beim Newsletter-DOI); revoked setzt die Nummer auf die Sperrliste.
 */
export async function setThreadConsent(
  db: D1Database,
  o: {
    threadId: string;
    status: Exclude<WaConsentStatus, "requested">;
    method: WaConsentMethod;
    source?: string | null;
    text?: string | null;
    by?: string | null;
    now: string;
  },
): Promise<boolean> {
  const t = await db.prepare(`SELECT id, wa_phone, contact_id, consent_status FROM wa_threads WHERE id = ?`).bind(o.threadId).first<{
    id: string;
    wa_phone: string | null;
    contact_id: string | null;
    consent_status: string | null;
  }>();
  if (!t) return false;
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(`UPDATE wa_threads SET consent_status = ?, consent_at = ?, consent_method = ?, consent_source = ?, consent_by = ?, updated_at = ? WHERE id = ?`)
      .bind(o.status, o.now, o.method, o.source ?? null, o.by ?? null, o.now, t.id),
  ];
  if (t.contact_id) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO consents (id, contact_id, channel, purpose, action, method, source, consent_text, occurred_at, details)
           VALUES (?, ?, 'whatsapp', 'whatsapp', ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          newId(),
          t.contact_id,
          o.status === "granted" ? "confirmed" : "revoked",
          o.method,
          o.source ?? null,
          o.text ?? null,
          o.now,
          JSON.stringify({ threadId: t.id, status: o.status, ...(o.by ? { by: o.by } : {}) }),
        ),
    );
  }
  if (t.wa_phone && o.status === "granted") {
    stmts.push(db.prepare(`DELETE FROM suppressions WHERE channel = 'whatsapp' AND address = ? AND reason = 'unsubscribe'`).bind(t.wa_phone));
  }
  if (t.wa_phone && o.status === "revoked") {
    stmts.push(
      db
        .prepare(
          `INSERT INTO suppressions (id, channel, address, reason, source, details, created_at) VALUES (?, 'whatsapp', ?, 'unsubscribe', ?, '{}', ?)
           ON CONFLICT(channel, address) DO NOTHING`,
        )
        .bind(newId(), t.wa_phone, o.method === "stop_word" ? "whatsapp_stop" : "admin", o.now),
    );
  }
  stmts.push(
    insertEventStmt(db, {
      type: `whatsapp.consent_${o.status}`,
      channel: "whatsapp",
      contactId: t.contact_id,
      data: { threadId: t.id, method: o.method, ...(o.by ? { by: o.by } : {}) },
      occurredAt: o.now,
    }),
  );
  await db.batch(stmts);
  return true;
}

export type ConsentRequestResult = { status: "queued" | "already" | "duplicate" | "no_mobile" | "suppressed" | "disabled"; id?: string };

/**
 * Formular mit WhatsApp-Häkchen: Wunsch festhalten (consents „requested“ mit Text, IP, Browser) und Bestätigung vormerken.
 * Läuft im Public-Worker; gesendet wird im Minuten-Takt des Admin-Workers.
 */
export async function requestWaConsentFromForm(
  db: D1Database,
  o: { contactId: string; phone: string | null; source: string; leadId: string | null; ip: string | null; userAgent: string | null; now: string },
): Promise<ConsentRequestResult> {
  const settings = await loadWaConsentSettings(db);
  if (!settings.enabled) return { status: "disabled" };
  const phone = normalizePhone(o.phone);
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO consents (id, contact_id, channel, purpose, action, method, source, consent_text, ip_address, user_agent, occurred_at, details)
         VALUES (?, ?, 'whatsapp', 'whatsapp', 'requested', 'form', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(newId(), o.contactId, o.source, settings.checkboxText, o.ip, o.userAgent, o.now, JSON.stringify({ phone: phone ? "given" : "missing", leadId: o.leadId })),
  ];
  let result: ConsentRequestResult;
  if (!phone || !waLikelyMobile(phone)) {
    result = { status: "no_mobile" };
  } else if (await db.prepare(`SELECT 1 AS x FROM suppressions WHERE channel = 'whatsapp' AND address = ?`).bind(phone).first()) {
    result = { status: "suppressed" };
  } else if (await db.prepare(`SELECT 1 AS x FROM wa_threads WHERE wa_phone = ? AND consent_status = 'granted'`).bind(phone).first()) {
    result = { status: "already" };
  } else {
    const since = new Date(Date.parse(o.now) - 7 * 86_400_000).toISOString();
    const recent = await db
      .prepare(`SELECT id FROM wa_consent_requests WHERE phone = ? AND created_at >= ? AND status IN ('pending', 'sent') LIMIT 1`)
      .bind(phone, since)
      .first<{ id: string }>();
    if (recent) result = { status: "duplicate", id: recent.id };
    else {
      const id = newId();
      stmts.push(
        db
          .prepare(
            `INSERT INTO wa_consent_requests (id, contact_id, phone, kind, source, lead_id, consent_text, status, next_at, created_at)
             VALUES (?, ?, ?, 'form', ?, ?, ?, 'pending', ?, ?)`,
          )
          .bind(id, o.contactId, phone, o.source, o.leadId, settings.checkboxText, o.now, o.now),
      );
      result = { status: "queued", id };
    }
  }
  await db.batch(stmts);
  return result;
}

export interface WaConsentTickOptions {
  fetch?: FetchLike;
  now?: Date;
}

/** Minuten-Takt: Antworten auswerten, Bestätigungen senden, Dank/Bestätigung verschicken. */
export async function runWhatsAppConsentTick(env: Env, opts: WaConsentTickOptions = {}): Promise<{ signals: number; sent: number; replies: number }> {
  const out = { signals: 0, sent: 0, replies: 0 };
  if (env.WORKER_ROLE === "public") return out;
  const db = env.DB;
  const now = opts.now ?? new Date();
  const iso = now.toISOString();
  const settings = await loadWaConsentSettings(db);
  out.signals = await scanInbound(db, settings, iso);

  const cfg = whatsAppConfig(env);
  if (!cfg) return out;
  let wa: WhatsAppClient | null = null;
  const client = async () => (wa ??= new WhatsAppClient({ ...cfg, messagingAccountId: (await loadWhatsAppSettings(db)).messagingAccountId }, opts.fetch));
  out.sent = await sendPending(db, settings, client, iso);
  out.replies = await sendReplies(db, settings, client, now);
  return out;
}

/** Neue eingehende Nachrichten: Knopf-Antworten, Link-Text, „Stopp“. */
async function scanInbound(db: D1Database, settings: WaConsentSettings, iso: string): Promise<number> {
  const cur = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(CURSOR_KEY).first<{ value: string }>();
  if (!cur) {
    const max = await db.prepare(`SELECT coalesce(max(rowid), 0) AS m FROM wa_messages`).first<{ m: number }>();
    await setSetting(db, CURSOR_KEY, String(max?.m ?? 0), iso);
    return 0;
  }
  let cursor = Number(cur.value) || 0;
  const rows = await db
    .prepare(
      `SELECT rowid AS rid, id, thread_id, direction, type, body, reply_to, reply_id, created_at FROM wa_messages WHERE rowid > ? ORDER BY rowid LIMIT 50`,
    )
    .bind(cursor)
    .all<{ rid: number; id: string; thread_id: string; direction: string; type: string; body: string | null; reply_to: string | null; reply_id: string | null; created_at: string }>();
  if (!rows.results.length) return 0;
  let hits = 0;
  try {
    for (const m of rows.results) {
      cursor = m.rid;
      if (m.direction !== "in") continue;
      hits += await handleSignal(db, settings, m, iso);
    }
  } finally {
    await setSetting(db, CURSOR_KEY, String(cursor), iso);
  }
  return hits;
}

async function handleSignal(
  db: D1Database,
  settings: WaConsentSettings,
  m: { id: string; thread_id: string; type: string; body: string | null; reply_to: string | null; reply_id: string | null; created_at: string },
  iso: string,
): Promise<number> {
  // 1. Knopf in der Bestätigungsvorlage (Antwort bezieht sich auf deren wamid).
  if (m.type === "button" && m.reply_to) {
    const req = await db
      .prepare(`SELECT id, source, consent_text FROM wa_consent_requests WHERE wamid = ? AND status IN ('sent', 'granted', 'declined') LIMIT 1`)
      .bind(m.reply_to)
      .first<{ id: string; source: string | null; consent_text: string | null }>();
    if (!req) return 0;
    const key = waTextKey(m.reply_id || m.body || "");
    const yes = key === waTextKey(settings.yesLabel);
    const no = key === waTextKey(settings.noLabel);
    if (!yes && !no) return 0;
    return answer(db, req.id, m.thread_id, yes, "whatsapp_button", req.source, req.consent_text, iso);
  }
  // 2. Antwort-Knopf im Chat („Zustimmung erfragen“): Kennung mc-consent-yes:<Anfrage>.
  if (m.type === "interactive" && m.reply_id) {
    const [kind, reqId] = m.reply_id.split(":");
    if ((kind !== CONSENT_YES_ID && kind !== CONSENT_NO_ID) || !reqId) return 0;
    const req = await db.prepare(`SELECT id, source, consent_text FROM wa_consent_requests WHERE id = ? AND thread_id = ?`).bind(reqId, m.thread_id).first<{
      id: string;
      source: string | null;
      consent_text: string | null;
    }>();
    if (!req) return 0;
    return answer(db, req.id, m.thread_id, kind === CONSENT_YES_ID, "chat_button", req.source, req.consent_text, iso);
  }
  if (m.type !== "text" || !m.body) return 0;
  // 3. „Stopp“ → widerrufen + Sperrliste.
  if (isWaStopWord(m.body)) {
    const t = await db.prepare(`SELECT contact_id, wa_phone FROM wa_threads WHERE id = ?`).bind(m.thread_id).first<{ contact_id: string | null; wa_phone: string | null }>();
    await db
      .prepare(
        `INSERT INTO wa_consent_requests (id, contact_id, thread_id, phone, kind, source, consent_text, status, created_at, answered_at)
         VALUES (?, ?, ?, ?, 'stop', 'whatsapp', ?, 'revoked', ?, ?)`,
      )
      .bind(newId(), t?.contact_id ?? null, m.thread_id, t?.wa_phone ?? null, m.body.slice(0, 200), iso, m.created_at)
      .run();
    await setThreadConsent(db, { threadId: m.thread_id, status: "revoked", method: "stop_word", source: "whatsapp", text: m.body.slice(0, 200), now: iso });
    return 1;
  }
  // 4. Vorbereiteter Text aus dem WhatsApp-Link.
  if (waTextKey(m.body) === waTextKey(settings.linkText)) {
    const t = await db.prepare(`SELECT contact_id, wa_phone, consent_status FROM wa_threads WHERE id = ?`).bind(m.thread_id).first<{
      contact_id: string | null;
      wa_phone: string | null;
      consent_status: string | null;
    }>();
    if (t?.consent_status === "granted") return 0;
    await db
      .prepare(
        `INSERT INTO wa_consent_requests (id, contact_id, thread_id, phone, kind, source, consent_text, status, created_at, answered_at)
         VALUES (?, ?, ?, ?, 'link', 'whatsapp_link', ?, 'granted', ?, ?)`,
      )
      .bind(newId(), t?.contact_id ?? null, m.thread_id, t?.wa_phone ?? null, settings.linkText, iso, m.created_at)
      .run();
    await setThreadConsent(db, { threadId: m.thread_id, status: "granted", method: "link", source: "whatsapp_link", text: settings.linkText, now: iso });
    return 1;
  }
  return 0;
}

async function answer(
  db: D1Database,
  reqId: string,
  threadId: string,
  yes: boolean,
  method: WaConsentMethod,
  source: string | null,
  text: string | null,
  iso: string,
): Promise<number> {
  // Nur die erste Antwort zählt für die Dankesnachricht; ein späteres Umentscheiden ändert den Stand trotzdem.
  await db
    .prepare(`UPDATE wa_consent_requests SET status = ?, answered_at = coalesce(answered_at, ?), thread_id = coalesce(thread_id, ?) WHERE id = ?`)
    .bind(yes ? "granted" : "declined", iso, threadId, reqId)
    .run();
  await setThreadConsent(db, { threadId, status: yes ? "granted" : "declined", method, source, text, now: iso });
  return 1;
}

/** Vorgemerkte Bestätigungsanfragen senden (Vorlage, kostenpflichtig). */
async function sendPending(db: D1Database, settings: WaConsentSettings, client: () => Promise<WhatsAppClient>, iso: string): Promise<number> {
  const rows = await db
    .prepare(
      `SELECT id, contact_id, phone, attempts FROM wa_consent_requests INDEXED BY idx_wa_consent_due
       WHERE status = 'pending' AND next_at <= ? ORDER BY next_at LIMIT ?`,
    )
    .bind(iso, SEND_PER_TICK)
    .all<{ id: string; contact_id: string | null; phone: string | null; attempts: number }>();
  if (!rows.results.length) return 0;
  const skip = (id: string, error: string) => db.prepare(`UPDATE wa_consent_requests SET status = 'skipped', error = ?, next_at = NULL WHERE id = ?`).bind(error, id).run();
  if (!settings.enabled) {
    for (const r of rows.results) await skip(r.id, "Bestätigung ausgeschaltet");
    return 0;
  }
  const template = await findTemplate(db, { name: settings.templateName });
  if (!template || template.status !== "APPROVED") {
    // Warten, bis die Vorlage freigegeben ist (höchstens 7 Tage, danach übersprungen).
    for (const r of rows.results) {
      const created = await db.prepare(`SELECT created_at FROM wa_consent_requests WHERE id = ?`).bind(r.id).first<{ created_at: string }>();
      if (created && Date.parse(iso) - Date.parse(created.created_at) > 7 * 86_400_000) await skip(r.id, "Bestätigungsvorlage nicht freigegeben");
      else await db.prepare(`UPDATE wa_consent_requests SET next_at = ?, error = ? WHERE id = ?`).bind(new Date(Date.parse(iso) + 30 * 60_000).toISOString(), "Vorlage noch nicht freigegeben", r.id).run();
    }
    return 0;
  }
  let sent = 0;
  for (const r of rows.results) {
    if (!r.contact_id) {
      await skip(r.id, "Kontakt gelöscht");
      continue;
    }
    const claim = await db
      .prepare(`UPDATE wa_consent_requests SET next_at = ? WHERE id = ? AND status = 'pending' AND next_at <= ?`)
      .bind(new Date(Date.parse(iso) + 10 * 60_000).toISOString(), r.id, iso)
      .run();
    if (!claim.meta.changes) continue;
    const thread = await ensureThreadForContactPhone(db, r.contact_id, r.phone, iso);
    if ("error" in thread) {
      await skip(r.id, thread.error === "no_mobile" ? "keine Mobilnummer" : "keine Telefonnummer");
      continue;
    }
    const state = await db.prepare(`SELECT consent_status FROM wa_threads WHERE id = ?`).bind(thread.id).first<{ consent_status: string | null }>();
    if (state?.consent_status === "granted") {
      await db.prepare(`UPDATE wa_consent_requests SET status = 'skipped', error = 'bereits eingewilligt', next_at = NULL, thread_id = ? WHERE id = ?`).bind(thread.id, r.id).run();
      continue;
    }
    const res = await sendTemplateToThread(db, await client(), {
      threadId: thread.id,
      template,
      values: {},
      by: WA_AUTO_SENDER,
      kind: "consent",
      requireConsent: false,
      now: iso,
    });
    if (res.ok) {
      sent++;
      await db.batch([
        db
          .prepare(`UPDATE wa_consent_requests SET status = 'sent', wamid = ?, thread_id = ?, sent_at = ?, next_at = NULL, error = NULL WHERE id = ?`)
          .bind(res.wamid, thread.id, iso, r.id),
        db
          .prepare(`UPDATE wa_threads SET consent_status = CASE WHEN consent_status = 'granted' THEN consent_status ELSE 'requested' END, updated_at = ? WHERE id = ?`)
          .bind(iso, thread.id),
      ]);
      continue;
    }
    if (res.error === "whatsapp_error" && res.retryable && r.attempts + 1 < MAX_ATTEMPTS) {
      await db
        .prepare(`UPDATE wa_consent_requests SET attempts = attempts + 1, next_at = ?, error = ?, thread_id = ? WHERE id = ?`)
        .bind(new Date(Date.parse(iso) + Math.min(60, 2 ** (r.attempts + 1)) * 60_000).toISOString(), res.message.slice(0, 300), thread.id, r.id)
        .run();
      continue;
    }
    const error =
      res.error === "whatsapp_error" ? res.message : res.error === "missing_values" ? `Wert fehlt: ${(res.missing ?? []).join(", ")}` : res.error === "suppressed" ? "Nummer gesperrt" : res.error;
    await db
      .prepare(`UPDATE wa_consent_requests SET status = ?, error = ?, next_at = NULL, thread_id = ?, attempts = attempts + 1 WHERE id = ?`)
      .bind(res.error === "suppressed" ? "skipped" : "failed", error.slice(0, 300), thread.id, r.id)
      .run();
  }
  return sent;
}

/** Gespräch für die Nummer der Anfrage (nicht unbedingt die aktuelle Nummer des Kontakts). */
async function ensureThreadForContactPhone(db: D1Database, contactId: string, phone: string | null, iso: string) {
  if (phone) {
    const t = await db.prepare(`SELECT id, contact_id FROM wa_threads WHERE wa_phone = ? ORDER BY updated_at DESC LIMIT 1`).bind(phone).first<{ id: string; contact_id: string | null }>();
    if (t) {
      if (!t.contact_id) await db.prepare(`UPDATE wa_threads SET contact_id = ? WHERE id = ?`).bind(contactId, t.id).run();
      return { id: t.id };
    }
    if (!waLikelyMobile(phone)) return { error: "no_mobile" as const };
    const id = newId();
    await db
      .prepare(
        `INSERT INTO wa_threads (id, wa_user_id, wa_phone, profile_name, contact_id, contact_manual, unread, status, created_at, updated_at)
         VALUES (?, NULL, ?, NULL, ?, 0, 0, 'done', ?, ?)`,
      )
      .bind(id, phone, contactId, iso, iso)
      .run();
    return { id };
  }
  return ensureThreadForContact(db, contactId, null, iso);
}

/** Dank nach „Ja“, Antwort nach „Nein“/„Stopp“ (im offenen 24-Stunden-Fenster, kostenlos). */
async function sendReplies(db: D1Database, settings: WaConsentSettings, client: () => Promise<WhatsAppClient>, now: Date): Promise<number> {
  const since = new Date(now.getTime() - 23 * 3_600_000).toISOString();
  const rows = await db
    .prepare(
      `SELECT id, thread_id, status FROM wa_consent_requests INDEXED BY idx_wa_consent_reply
       WHERE reply_at IS NULL AND answered_at IS NOT NULL AND answered_at >= ? ORDER BY answered_at LIMIT 5`,
    )
    .bind(since)
    .all<{ id: string; thread_id: string | null; status: string }>();
  let n = 0;
  const iso = now.toISOString();
  for (const r of rows.results) {
    const claim = await db.prepare(`UPDATE wa_consent_requests SET reply_at = ? WHERE id = ? AND reply_at IS NULL`).bind(iso, r.id).run();
    if (!claim.meta.changes || !r.thread_id) continue;
    const text = r.status === "granted" ? settings.thanksText : r.status === "declined" ? settings.declinedText : r.status === "revoked" ? settings.stopText : "";
    if (!text) continue;
    // Nach „Stopp“ steht die Nummer auf der Sperrliste → Bestätigung direkt senden (sendThreadText würde ablehnen).
    if (r.status === "revoked") {
      const t = await db.prepare(`SELECT wa_phone FROM wa_threads WHERE id = ?`).bind(r.thread_id).first<{ wa_phone: string | null }>();
      if (!t?.wa_phone) continue;
      try {
        const wamid = await (await client()).sendText(t.wa_phone, text);
        await db
          .prepare(
            `INSERT INTO wa_messages (id, thread_id, direction, wamid, type, body, status, sent_by, created_at, status_at) VALUES (?, ?, 'out', ?, 'text', ?, 'accepted', ?, ?, ?)`,
          )
          .bind(newId(), r.thread_id, wamid, text, WA_AUTO_SENDER, iso, iso)
          .run();
        n++;
      } catch (e) {
        console.error("WhatsApp-Stopp-Bestätigung:", e instanceof WhatsAppError ? e.message : String(e));
      }
      continue;
    }
    const res = await sendThreadText(db, await client(), r.thread_id, text, WA_AUTO_SENDER, "auto", iso);
    if (res.ok) n++;
  }
  return n;
}

/**
 * „Zustimmung erfragen“ aus dem Postfach: im offenen Fenster Nachricht mit Antwort-Knöpfen (kostenlos),
 * sonst Bestätigungsvorlage (kostenpflichtig, braucht `allowTemplate`).
 */
export async function askConsentInThread(
  db: D1Database,
  wa: WhatsAppClient,
  o: { threadId: string; by: string; allowTemplate: boolean; now: string },
): Promise<
  | { ok: true; via: "buttons" | "template"; requestId: string }
  | { ok: false; error: "not_found" | "no_phone" | "suppressed" | "already" | "window_closed" | "template_unavailable" | "whatsapp_error"; message?: string }
> {
  const settings = await loadWaConsentSettings(db);
  const t = await db.prepare(`SELECT id, wa_phone, contact_id, consent_status, last_inbound_at FROM wa_threads WHERE id = ?`).bind(o.threadId).first<{
    id: string;
    wa_phone: string | null;
    contact_id: string | null;
    consent_status: string | null;
    last_inbound_at: string | null;
  }>();
  if (!t) return { ok: false, error: "not_found" };
  if (!t.wa_phone) return { ok: false, error: "no_phone" };
  if (t.consent_status === "granted") return { ok: false, error: "already" };
  if (await db.prepare(`SELECT 1 AS x FROM suppressions WHERE channel = 'whatsapp' AND address = ?`).bind(t.wa_phone).first())
    return { ok: false, error: "suppressed" };
  const reqId = newId();
  const open = waWindowOpen(t.last_inbound_at, Date.parse(o.now));
  if (open) {
    try {
      const wamid = await wa.sendButtons(t.wa_phone, settings.askText, [
        { id: `${CONSENT_YES_ID}:${reqId}`, title: settings.yesLabel },
        { id: `${CONSENT_NO_ID}:${reqId}`, title: settings.noLabel },
      ]);
      const body = `${settings.askText}\n\n[${settings.yesLabel}] [${settings.noLabel}]`;
      await db.batch([
        db
          .prepare(
            `INSERT INTO wa_consent_requests (id, contact_id, thread_id, phone, kind, source, consent_text, status, wamid, created_at, sent_at)
             VALUES (?, ?, ?, ?, 'chat', ?, ?, 'sent', ?, ?, ?)`,
          )
          .bind(reqId, t.contact_id, t.id, t.wa_phone, `chat:${o.by}`, settings.askText, wamid, o.now, o.now),
        db
          .prepare(`INSERT INTO wa_messages (id, thread_id, direction, wamid, type, body, status, sent_by, created_at, status_at) VALUES (?, ?, 'out', ?, 'interactive', ?, 'accepted', ?, ?, ?)`)
          .bind(newId(), t.id, wamid, body, o.by, o.now, o.now),
        db
          .prepare(`UPDATE wa_threads SET consent_status = 'requested', last_message_at = ?, last_preview = ?, updated_at = ? WHERE id = ?`)
          .bind(o.now, "Sie: Zustimmung erfragt", o.now, t.id),
      ]);
      return { ok: true, via: "buttons", requestId: reqId };
    } catch (e) {
      return { ok: false, error: "whatsapp_error", message: e instanceof Error ? e.message : String(e) };
    }
  }
  if (!o.allowTemplate) return { ok: false, error: "window_closed" };
  const template = await findTemplate(db, { name: settings.templateName });
  if (!template || template.status !== "APPROVED") return { ok: false, error: "template_unavailable" };
  const res = await sendTemplateToThread(db, wa, { threadId: t.id, template, values: {}, by: o.by, kind: "consent", requireConsent: false, now: o.now });
  if (!res.ok) return { ok: false, error: res.error === "whatsapp_error" ? "whatsapp_error" : "template_unavailable", message: res.error === "whatsapp_error" ? res.message : res.error };
  await db.batch([
    db
      .prepare(
        `INSERT INTO wa_consent_requests (id, contact_id, thread_id, phone, kind, source, consent_text, status, wamid, created_at, sent_at)
         VALUES (?, ?, ?, ?, 'template', ?, ?, 'sent', ?, ?, ?)`,
      )
      .bind(reqId, t.contact_id, t.id, t.wa_phone, `chat:${o.by}`, res.text, res.wamid, o.now, o.now),
    db.prepare(`UPDATE wa_threads SET consent_status = 'requested', updated_at = ? WHERE id = ?`).bind(o.now, t.id),
  ]);
  return { ok: true, via: "template", requestId: reqId };
}
