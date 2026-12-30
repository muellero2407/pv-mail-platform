/**
 * Mail an die zuständige Person, wenn in ihrem WhatsApp-Gespräch eine neue Nachricht ankommt.
 * Minuten-Takt im Admin-Worker (der Webhook läuft im Public-Worker). Regeln:
 *  - nur zugewiesene Gespräche, nur wenn die Person das in „Meine Benachrichtigungen“ eingeschaltet hat;
 *  - Nachricht erst nach ≥ 60 s ansehen: Wer das Gespräch gerade offen hat, hat sie bis dahin gelesen (unread = 0) → keine Mail;
 *  - höchstens eine Mail je Gespräch alle WA_MESSAGE_MAIL_GAP_MIN Minuten (wa_threads.notified_at).
 * Lesemarke: settings `wa_notify_cursor` (rowid von wa_messages); erster Lauf = aktueller Stand, keine Mails für Altes.
 */
import { WA_MESSAGE_MAIL_GAP_MIN, WA_TYPE_LABEL } from "@pv/shared";
import type { Env } from "../env.js";
import type { MailProvider } from "../mail/mail-provider.js";
import { createMailProvider } from "../mail/factory.js";
import { deliverNotice, notifyContext, type NotifyContext } from "../notify/team.js";
import { loadUserPrefs } from "../auth/user-prefs.js";

const CURSOR_KEY = "wa_notify_cursor";
const SETTLE_MS = 60_000;
const BATCH = 50;

async function setCursor(db: D1Database, value: number, iso: string) {
  await db
    .prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .bind(CURSOR_KEY, String(value), iso)
    .run();
}


export async function runWhatsAppNotifyTick(env: Env, opts: { now?: Date; provider?: MailProvider } = {}): Promise<number> {
  if (env.WORKER_ROLE === "public") return 0;
  const db = env.DB;
  const now = opts.now ?? new Date();
  const iso = now.toISOString();
  const cur = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(CURSOR_KEY).first<{ value: string }>();
  if (!cur) {
    const max = await db.prepare(`SELECT coalesce(max(rowid), 0) AS m FROM wa_messages`).first<{ m: number }>();
    await setCursor(db, max?.m ?? 0, iso);
    return 0;
  }
  const start = Number(cur.value) || 0;
  const rows = await db
    .prepare(`SELECT rowid AS rid, thread_id, direction, type, body, created_at FROM wa_messages WHERE rowid > ? ORDER BY rowid LIMIT ?`)
    .bind(start, BATCH)
    .all<{ rid: number; thread_id: string; direction: string; type: string; body: string | null; created_at: string }>();
  if (!rows.results.length) return 0;

  let cursor = start;
  // Je Gespräch nur die letzte neue Nachricht dieses Durchgangs zählt.
  const latest = new Map<string, { type: string; body: string | null; count: number }>();
  for (const m of rows.results) {
    if (Date.parse(m.created_at) > now.getTime() - SETTLE_MS) break; // noch zu frisch → nächster Takt
    cursor = m.rid;
    if (m.direction !== "in") continue;
    const prev = latest.get(m.thread_id);
    latest.set(m.thread_id, { type: m.type, body: m.body, count: (prev?.count ?? 0) + 1 });
  }
  if (cursor === start) return 0;

  let mail: MailProvider | null = opts.provider ?? null;
  let ctx: NotifyContext | null = null;
  let sent = 0;
  const gapStart = new Date(now.getTime() - WA_MESSAGE_MAIL_GAP_MIN * 60_000).toISOString();
  try {
    for (const [threadId, msg] of latest) {
      const t = await db
        .prepare(
          `SELECT t.id, t.assigned_to, t.unread, t.notified_at, t.wa_phone, t.profile_name, c.first_name, c.last_name, c.company
           FROM wa_threads t LEFT JOIN contacts c ON c.id = t.contact_id WHERE t.id = ?`,
        )
        .bind(threadId)
        .first<{ id: string; assigned_to: string | null; unread: number; notified_at: string | null; wa_phone: string | null; profile_name: string | null; first_name: string | null; last_name: string | null; company: string | null }>();
      if (!t?.assigned_to || t.unread <= 0) continue;
      if (t.notified_at && t.notified_at > gapStart) continue;
      const active = await db.prepare(`SELECT active FROM admin_users WHERE email = ?`).bind(t.assigned_to).first<{ active: number }>();
      if (active && !active.active) continue; // gesperrte Person bekommt keine Mails
      if (!(await loadUserPrefs(db, t.assigned_to)).waMessageMail) continue;
      // Reservieren (überlappende Takte)
      const claim = await db
        .prepare(`UPDATE wa_threads SET notified_at = ? WHERE id = ? AND (notified_at IS NULL OR notified_at <= ?)`)
        .bind(iso, t.id, gapStart)
        .run();
      if (!claim.meta.changes) continue;
      const name = [t.first_name, t.last_name].filter(Boolean).join(" ") || t.company || t.profile_name || t.wa_phone || "Unbekannt";
      const text0 = msg.type === "text" ? (msg.body ?? "") : msg.body || WA_TYPE_LABEL[msg.type as keyof typeof WA_TYPE_LABEL] || "Nachricht";
      const preview = text0.length > 300 ? `${text0.slice(0, 297)}…` : text0;
      const more = msg.count > 1 ? ` (${msg.count} neue Nachrichten)` : "";
      // Abwesenheit (→ Vertretung) und Ruhezeit (→ gesammelt) regelt deliverNotice.
      ctx ??= await notifyContext(env, () => (mail ??= createMailProvider(env)), now);
      const r = await deliverNotice(ctx, t.assigned_to, {
        kind: "wa_message",
        subject: `WhatsApp: neue Nachricht von ${name}`,
        intro: `${name} hat Ihnen auf WhatsApp geschrieben${more}:`,
        quote: preview,
        path: `#/whatsapp/${t.id}`,
        linkLabel: "Gespräch öffnen",
      });
      if (r === "sent") sent++;
    }
  } finally {
    await setCursor(db, cursor, iso);
  }
  return sent;
}
