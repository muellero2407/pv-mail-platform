/**
 * WhatsApp-Eisbrecher: Einstellungen (settings key `wa_icebreakers`) und Minuten-Takt (nur Admin-Worker,
 * dort liegt das Sende-Token). Der Takt liest neue eingehende Nachrichten ab einer Lesemarke (rowid, settings
 * `wa_auto_cursor`), erkennt Eisbrecher per Textvergleich und führt die eingestellten Aktionen aus:
 * Anfrage anlegen (Quelle whatsapp → Photovate-Übertragung nach Schalter), Team benachrichtigen, automatisch antworten.
 * Beim ersten Lauf beginnt die Lesemarke beim aktuellen Stand (alte Nachrichten lösen nichts aus).
 */
import {
  DEFAULT_WA_ICEBREAKER_SETTINGS,
  WA_ICEBREAKER_DEDUPE_DAYS,
  iceBreakerReplyText,
  matchIceBreaker,
  nextBusinessTime,
  normalizeWaIceBreakers,
  type ParsedLead,
  type WaIceBreaker,
  type WaIceBreakerSettings,
} from "@pv/shared";
import type { Env } from "../env.js";
import { insertEventStmt } from "../lib/events.js";
import { ingestLead } from "../leads/service.js";
import { notifyRecipients } from "../leads/notify.js";
import { createMailProvider } from "../mail/factory.js";
import type { MailProvider } from "../mail/mail-provider.js";
import { SendService } from "../mail/send-service.js";
import { WhatsAppClient, loadWhatsAppSettings, whatsAppConfig, type FetchLike } from "./client.js";
import { sendThreadText } from "./send.js";

const KEY = "wa_icebreakers";
const CURSOR_KEY = "wa_auto_cursor";
const BATCH = 30;
export const WA_AUTO_SENDER = "automatisch";

export async function loadIceBreakers(db: D1Database): Promise<WaIceBreakerSettings> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(KEY).first<{ value: string }>();
  if (!row) return DEFAULT_WA_ICEBREAKER_SETTINGS;
  try {
    return normalizeWaIceBreakers(JSON.parse(row.value)).settings;
  } catch {
    return DEFAULT_WA_ICEBREAKER_SETTINGS;
  }
}

export async function saveIceBreakers(db: D1Database, s: WaIceBreakerSettings, by: string, now: string): Promise<void> {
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

export function inBusinessHours(d: Date): boolean {
  return nextBusinessTime(d).getTime() === d.getTime();
}

function splitName(name: string | null): { firstName: string | null; lastName: string | null } {
  const parts = (name ?? "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (!parts.length) return { firstName: null, lastName: null };
  if (parts.length === 1) return { firstName: parts[0]!.slice(0, 80), lastName: null };
  return { firstName: parts.slice(0, -1).join(" ").slice(0, 80), lastName: parts[parts.length - 1]!.slice(0, 80) };
}

interface ThreadInfo {
  id: string;
  wa_phone: string | null;
  profile_name: string | null;
  contact_id: string | null;
  contact_manual: number;
}

export interface WaAutoTickOptions {
  fetch?: FetchLike;
  provider?: MailProvider;
  now?: Date;
}

/** Ein Takt: neue Eingänge prüfen. Liefert die Zahl erkannter Eisbrecher. */
export async function runWhatsAppAutoTick(env: Env, opts: WaAutoTickOptions = {}): Promise<number> {
  if (env.WORKER_ROLE === "public") return 0;
  const db = env.DB;
  const settings = await loadIceBreakers(db);
  if (!settings.items.length) return 0;
  const now = opts.now ?? new Date();
  const iso = now.toISOString();

  const cur = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(CURSOR_KEY).first<{ value: string }>();
  if (!cur) {
    const max = await db.prepare(`SELECT coalesce(max(rowid), 0) AS m FROM wa_messages`).first<{ m: number }>();
    await setSetting(db, CURSOR_KEY, String(max?.m ?? 0), iso);
    return 0;
  }
  let cursor = Number(cur.value) || 0;
  const rows = await db
    .prepare(`SELECT rowid AS rid, id, thread_id, direction, body, created_at FROM wa_messages WHERE rowid > ? ORDER BY rowid LIMIT ?`)
    .bind(cursor, BATCH)
    .all<{ rid: number; id: string; thread_id: string; direction: string; body: string | null; created_at: string }>();
  if (!rows.results.length) return 0;

  let wa: WhatsAppClient | null | undefined;
  const client = async () => {
    if (wa !== undefined) return wa;
    const cfg = whatsAppConfig(env);
    wa = cfg ? new WhatsAppClient({ ...cfg, messagingAccountId: (await loadWhatsAppSettings(db)).messagingAccountId }, opts.fetch) : null;
    return wa;
  };
  let mail: MailProvider | null = opts.provider ?? null;
  const provider = () => (mail ??= createMailProvider(env));

  let hits = 0;
  try {
    for (const m of rows.results) {
      cursor = m.rid;
      if (m.direction !== "in") continue;
      const item = matchIceBreaker(m.body, settings.items);
      if (!item) continue;
      // Reservieren: verhindert doppelte Aktionen bei überlappenden Takten.
      const claim = await db.prepare(`UPDATE wa_messages SET icebreaker_id = ? WHERE id = ? AND icebreaker_id IS NULL`).bind(item.id, m.id).run();
      if (!claim.meta.changes) continue;
      hits++;
      await handleIceBreaker(env, item, settings, m, { client, provider, now, iso }).catch((e: unknown) =>
        console.error("WhatsApp-Eisbrecher:", e instanceof Error ? e.message : String(e)),
      );
    }
  } finally {
    await setSetting(db, CURSOR_KEY, String(cursor), iso);
  }
  return hits;
}

async function handleIceBreaker(
  env: Env,
  item: WaIceBreaker,
  settings: WaIceBreakerSettings,
  m: { id: string; thread_id: string; created_at: string },
  ctx: { client: () => Promise<WhatsAppClient | null>; provider: () => MailProvider; now: Date; iso: string },
): Promise<void> {
  const db = env.DB;
  const thread = await db
    .prepare(`SELECT id, wa_phone, profile_name, contact_id, contact_manual FROM wa_threads WHERE id = ?`)
    .bind(m.thread_id)
    .first<ThreadInfo>();
  if (!thread) return;
  await db.prepare(`UPDATE wa_threads SET topic = ? WHERE id = ?`).bind(item.text, thread.id).run();

  const since = new Date(Date.parse(m.created_at) - WA_ICEBREAKER_DEDUPE_DAYS * 86_400_000).toISOString();
  const duplicate = !!(await db
    .prepare(`SELECT 1 AS x FROM wa_messages WHERE thread_id = ? AND icebreaker_id = ? AND id <> ? AND created_at >= ? LIMIT 1`)
    .bind(thread.id, item.id, m.id, since)
    .first());

  let leadId: string | null = null;
  let contactId = thread.contact_id;
  if (!duplicate && item.createLead && thread.wa_phone) {
    const lead: ParsedLead = {
      source: "whatsapp",
      externalLeadId: `wa:${m.id}`,
      formName: `WhatsApp – ${item.text}`.slice(0, 120),
      isTest: false,
      contact: { phone: thread.wa_phone, ...splitName(thread.profile_name) },
      rawPayload: {
        message: item.text,
        channel: "whatsapp",
        threadId: thread.id,
        ...(item.interest ? { answers: { Interesse: item.interest } } : {}),
      },
    };
    const r = await ingestLead(db, lead, ctx.iso, { contactId: thread.contact_id });
    if (r.status === "stored") {
      leadId = r.leadId;
      if (r.contactId && !thread.contact_id && !thread.contact_manual) {
        await db.prepare(`UPDATE wa_threads SET contact_id = ? WHERE id = ? AND contact_id IS NULL`).bind(r.contactId, thread.id).run();
        contactId = r.contactId;
      }
    }
  }

  if (!duplicate && item.notify) await notifyIceBreaker(env, ctx.provider, item, thread, contactId, leadId);

  let replied: "sent" | "failed" | "skipped" = "skipped";
  const text = iceBreakerReplyText(item, settings.afterHoursNote, inBusinessHours(ctx.now));
  if (text) {
    const wa = await ctx.client();
    if (wa) {
      const r = await sendThreadText(db, wa, thread.id, text, WA_AUTO_SENDER, "auto", ctx.iso);
      replied = r.ok ? "sent" : r.error === "whatsapp_error" ? "failed" : "skipped";
    }
  }
  await insertEventStmt(db, {
    type: "whatsapp.icebreaker",
    channel: "whatsapp",
    contactId,
    data: { threadId: thread.id, icebreakerId: item.id, leadId, duplicate, replied },
    occurredAt: ctx.iso,
  }).run();
}

async function notifyIceBreaker(
  env: Env,
  provider: () => MailProvider,
  item: WaIceBreaker,
  thread: ThreadInfo,
  contactId: string | null,
  leadId: string | null,
): Promise<void> {
  const to = item.notifyTo ? item.notifyTo.split(/,\s*/).filter(Boolean) : notifyRecipients(env);
  if (!to.length) return;
  let contactName: string | null = null;
  if (contactId) {
    const c = await env.DB.prepare(`SELECT first_name, last_name, company FROM contacts WHERE id = ?`).bind(contactId).first<{
      first_name: string | null;
      last_name: string | null;
      company: string | null;
    }>();
    contactName = c ? [c.first_name, c.last_name].filter(Boolean).join(" ") || c.company : null;
  }
  const name = contactName || thread.profile_name || thread.wa_phone || "Unbekannt";
  const rows: [string, string | null][] = [
    ["Eisbrecher", item.text],
    ["Name", name],
    ["WhatsApp-Name", thread.profile_name && thread.profile_name !== name ? thread.profile_name : null],
    ["Telefon", thread.wa_phone],
    ["Anfrage", leadId ? "angelegt (Kontakte → Anfragen)" : null],
    ["Automatische Antwort", item.reply ? "wird gesendet" : "keine – bitte selbst antworten"],
  ];
  const filled = rows.filter((r): r is [string, string] => !!r[1]);
  const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
  const subject = `WhatsApp: ${item.text} – ${name}`.slice(0, 200);
  const hint = "Antworten im Marketing Cockpit unter Kontakte → WhatsApp (freie Antworten sind 24 Stunden lang möglich).";
  const text = ["Neue WhatsApp-Nachricht über einen Eisbrecher", "", ...filled.map(([k, v]) => `${k}: ${v}`), "", hint].join("\n");
  const html = `<!doctype html><html lang="de"><body style="font-family:Arial,Helvetica,sans-serif;color:#1d2433">
<h2 style="font-size:18px">Neue WhatsApp-Nachricht über einen Eisbrecher</h2>
<table cellpadding="6" cellspacing="0" style="border-collapse:collapse;font-size:14px">
${filled.map(([k, v]) => `<tr><td style="color:#5b6475;vertical-align:top;white-space:nowrap">${esc(k)}</td><td>${esc(v)}</td></tr>`).join("\n")}
</table>
<p style="font-size:13px;color:#5b6475">${esc(hint)}</p>
</body></html>`;
  const service = new SendService(env, provider());
  for (const address of to) {
    try {
      const r = await service.sendEmail({ to: address, subject, text, html, kind: "transactional", contactId: null });
      if (r.status !== "sent") console.warn("WhatsApp-Benachrichtigung nicht gesendet:", r.status);
    } catch (e) {
      console.error("WhatsApp-Benachrichtigung fehlgeschlagen:", e instanceof Error ? e.message : String(e));
    }
  }
}
