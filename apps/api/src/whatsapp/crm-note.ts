/**
 * WhatsApp → Photovate (von Hand): ausgewählte Nachrichten eines Gesprächs als Notiz am Photovate-Kontakt
 * (sonst am Photovate-Lead des Kontakts). Dateien gehen getrennt als Dokument ans Projekt (crm-files.ts); die Notiz
 * nennt sie mit Ablageort bzw. dem Dateinamen wie beim Herunterladen aus dem Cockpit.
 */
import { WA_MEDIA_MIME, waDownloadName } from "@pv/shared";
import type { Env } from "../env.js";
import { enqueueCrmWrite, loadCrmWriteSettings, noteTarget, processCrmWrite, type CrmWriteRow } from "../crm/writes.js";
import type { PhotovateWriter } from "../crm/photovate-write.js";
import { insertEventStmt } from "../lib/events.js";
import { WA_DOC_TYPE, dealLabel } from "./crm-files.js";

/** Höchstlänge je Notiz (Notizen werden auf 6.000 Zeichen gekürzt – etwas Luft für den Kopf). */
export const WA_NOTE_MAX = 5800;
/** Höchstens so viele Nachrichten je Übertragung. */
export const WA_NOTE_MAX_MESSAGES = 300;
/** Höchstens so viele Notizen je Übertragung (lange Verläufe werden aufgeteilt). */
export const WA_NOTE_MAX_PARTS = 8;

export interface WaNoteMessage {
  id: string;
  direction: "in" | "out";
  type: string;
  body: string | null;
  sent_by: string | null;
  created_at: string;
  media_mime: string | null;
  media_filename: string | null;
  media_status: string | null;
  /** Datei liegt als Photovate-Dokument vor: „Projekt 1234 (PV-Anlage)“. */
  doc_label?: string | null;
}

export interface WaNoteThread {
  name: string;
  phone: string | null;
}

const STAMP = new Intl.DateTimeFormat("de-DE", {
  timeZone: "Europe/Berlin",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** Eine Zeile je Nachricht: „30.12.2026, 14:32 · Kunde: …“. */
export function waNoteLine(m: WaNoteMessage, thread: WaNoteThread, names: Record<string, string>): string {
  const who =
    m.direction === "in"
      ? "Kunde"
      : !m.sent_by
        ? "Team"
        : m.sent_by === "automatisch"
          ? "Automatische Antwort"
          : (names[m.sent_by.toLowerCase()] ?? m.sent_by.split("@")[0]);
  let text = (m.body ?? "").replace(/\r\n?/g, "\n").trim();
  const info = m.media_mime ? WA_MEDIA_MIME[m.media_mime] : undefined;
  if (info && m.media_status === "stored") {
    const file = waDownloadName({ name: thread.name, phone: thread.phone, at: m.created_at, kind: info.kind, ext: info.ext, originalName: m.media_filename });
    text = m.doc_label
      ? `${text || "Datei"} – in Photovate: ${m.doc_label} → ${WA_DOC_TYPE}: ${file}`
      : `${text || "Datei"} – Datei im Cockpit: ${file}`;
  } else if (info && m.media_status && m.media_status !== "stored") {
    text = `${text || "Datei"} (Datei nicht im Cockpit gespeichert)`;
  }
  if (!text) text = `[${m.type}]`;
  // Mehrzeilige Nachrichten eingerückt, damit die Zuordnung zur Zeile erhalten bleibt.
  return `${STAMP.format(new Date(m.created_at))} · ${who}: ${text.replace(/\n/g, "\n    ")}`;
}

/** Notiztexte (bei langen Verläufen mehrere), je mit den enthaltenen Nachrichten. */
export function waNoteParts(messages: WaNoteMessage[], thread: WaNoteThread, names: Record<string, string>, by: string): { text: string; ids: string[] }[] {
  const head = (part: number, total: number) =>
    `WhatsApp-Verlauf mit ${thread.name}${thread.phone ? ` (${thread.phone})` : ""}${total > 1 ? ` – Teil ${part}/${total}` : ""}`;
  const foot = `– übertragen von ${names[by.toLowerCase()] ?? by} (Marketing Cockpit)`;
  const room = WA_NOTE_MAX - head(9, 9).length - foot.length - 8;
  const groups: { lines: string[]; ids: string[]; len: number }[] = [];
  for (const m of messages) {
    let line = waNoteLine(m, thread, names);
    if (line.length > room) line = `${line.slice(0, room - 1)}…`;
    let g = groups[groups.length - 1];
    if (!g || g.len + line.length + 1 > room) {
      g = { lines: [], ids: [], len: 0 };
      groups.push(g);
    }
    g.lines.push(line);
    g.ids.push(m.id);
    g.len += line.length + 1;
  }
  return groups.map((g, i) => ({ text: `${head(i + 1, groups.length)}\n\n${g.lines.join("\n")}\n\n${foot}`, ids: g.ids }));
}

export type WaNoteError = "disabled" | "not_found" | "no_contact" | "not_in_crm" | "nothing_new" | "too_long";

/**
 * Überträgt Nachrichten eines Gesprächs. Ohne messageIds: alle noch nicht übertragenen ab `since`.
 * Bereits übertragene (Vorgang erledigt oder noch offen) werden übersprungen.
 */
export async function transferWaMessages(
  env: Env,
  writer: () => PhotovateWriter,
  o: { threadId: string; messageIds?: string[]; since?: string | null; by: string },
): Promise<{ error: WaNoteError } | { writes: CrmWriteRow[]; messages: number; skipped: number }> {
  const db = env.DB;
  const settings = await loadCrmWriteSettings(db);
  if (!settings.whatsapp.enabled) return { error: "disabled" };
  const t = await db
    .prepare(
      `SELECT t.id, t.contact_id, t.wa_phone, t.profile_name, c.first_name, c.last_name, c.company
       FROM wa_threads t LEFT JOIN contacts c ON c.id = t.contact_id WHERE t.id = ?`,
    )
    .bind(o.threadId)
    .first<{ id: string; contact_id: string | null; wa_phone: string | null; profile_name: string | null; first_name: string | null; last_name: string | null; company: string | null }>();
  if (!t) return { error: "not_found" };
  if (!t.contact_id) return { error: "no_contact" };
  if (!(await noteTarget(db, t.contact_id))) return { error: "not_in_crm" };

  const cols = `m.id, m.direction, m.type, m.body, m.sent_by, m.created_at, m.media_mime, m.media_filename, m.media_status,
    (SELECT w.status FROM crm_writes w WHERE w.id = m.crm_write_id) AS crm_status,
    CASE WHEN m.crm_doc_status = 'done' THEN m.crm_doc_deal_id END AS doc_deal`;
  let rows: (WaNoteMessage & { crm_status: string | null; doc_deal: string | null })[];
  if (o.messageIds) {
    const ids = [...new Set(o.messageIds)].slice(0, WA_NOTE_MAX_MESSAGES);
    if (!ids.length) return { error: "nothing_new" };
    rows = (
      await db
        .prepare(`SELECT ${cols} FROM wa_messages m WHERE m.thread_id = ? AND m.id IN (${ids.map(() => "?").join(",")}) ORDER BY m.created_at, m.id`)
        .bind(o.threadId, ...ids)
        .all<WaNoteMessage & { crm_status: string | null; doc_deal: string | null }>()
    ).results;
  } else {
    rows = (
      await db
        .prepare(`SELECT ${cols} FROM wa_messages m WHERE m.thread_id = ? AND m.created_at >= ? ORDER BY m.created_at, m.id LIMIT ${WA_NOTE_MAX_MESSAGES}`)
        .bind(o.threadId, o.since ?? "")
        .all<WaNoteMessage & { crm_status: string | null; doc_deal: string | null }>()
    ).results;
  }
  const fresh = rows.filter((r) => r.crm_status !== "done" && r.crm_status !== "pending");
  if (!fresh.length) return { error: "nothing_new" };
  const dealIds = [...new Set(fresh.map((r) => r.doc_deal).filter((x): x is string => !!x))];
  if (dealIds.length) {
    const deals = await db
      .prepare(
        `SELECT d.photovate_id, d.deal_number, p.name AS project_type FROM crm_deals d
         LEFT JOIN crm_lookups p ON p.system = 'photovate' AND p.kind = 'project_type' AND p.external_id = d.project_type_id
         WHERE d.photovate_id IN (${dealIds.map(() => "?").join(",")})`,
      )
      .bind(...dealIds)
      .all<{ photovate_id: string; deal_number: string | null; project_type: string | null }>();
    const label = new Map(deals.results.map((d) => [d.photovate_id, dealLabel({ number: d.deal_number, projectType: d.project_type })]));
    for (const r of fresh) if (r.doc_deal) r.doc_label = label.get(r.doc_deal) ?? "Projekt";
  }

  const users = await db.prepare(`SELECT email, name FROM admin_users WHERE name IS NOT NULL AND name <> ''`).all<{ email: string; name: string }>();
  const names = Object.fromEntries(users.results.map((u) => [u.email.toLowerCase(), u.name]));
  const name = [t.first_name, t.last_name].filter(Boolean).join(" ") || t.company || t.profile_name || t.wa_phone || "unbekannt";
  const parts = waNoteParts(fresh, { name, phone: t.wa_phone }, names, o.by);
  if (parts.length > WA_NOTE_MAX_PARTS) return { error: "too_long" };

  const ids: string[] = [];
  for (const p of parts) {
    const { id } = await enqueueCrmWrite(db, { kind: "note", contactId: t.contact_id, payload: { text: p.text, source: "whatsapp", threadId: t.id }, createdBy: o.by });
    ids.push(id);
    await db
      .prepare(`UPDATE wa_messages SET crm_write_id = ? WHERE thread_id = ? AND id IN (${p.ids.map(() => "?").join(",")})`)
      .bind(id, t.id, ...p.ids)
      .run();
  }
  await insertEventStmt(db, { type: "whatsapp.crm_note", contactId: t.contact_id, data: { threadId: t.id, messages: fresh.length, notes: parts.length, by: o.by } }).run();
  const w = writer();
  const writes: CrmWriteRow[] = [];
  for (const id of ids) {
    const r = await processCrmWrite(env, w, id);
    if (r) writes.push(r);
  }
  return { writes, messages: fresh.length, skipped: rows.length - fresh.length };
}
