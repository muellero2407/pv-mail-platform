/**
 * Schreiben nach Photovate – Warteschlange mit Protokoll (Tabelle crm_writes, Migration 0024).
 *
 * Arten:
 *   lead            Anfrage → Photovate-Lead (persons + addresses + leads, dazu eine Notiz mit Nachricht/Interessen).
 *                   Kontakt schon in Photovate → Notiz am Kontakt statt neuem Lead (abschaltbar);
 *                   offener Photovate-Lead aus einer früheren Anfrage desselben Kontakts → Notiz an diesem Lead.
 *   newsletter_flag Haken „newsletter“ am Photovate-Kontakt = angemeldet bei uns (gesetzt) bzw. abgemeldet/unzustellbar/Beschwerde (entfernt).
 *   note            Notiz am Photovate-Kontakt (sonst am Photovate-Lead des Kontakts).
 *   task            Aufgabe (manuell) in Photovate, ggf. am Projekt.
 *
 * Automatik nur mit eingeschaltetem Bereich (settings `crm_write`, Standard aus). Einzelübertragungen aus der Oberfläche gehen immer.
 * Mehrteilige Vorgänge speichern angelegte IDs in `result` und machen bei Wiederholung dort weiter (POST nie doppelt).
 * Free-Tarif: Takt mit Teilindizes (keine Vollscans), wenige Vorgänge je Minute.
 */
import { berlinDate } from "../ads/sync.js";
import { berlinOffsetHours } from "../tracking/insights.js";
import { LEAD_SOURCE_LABEL, normalizeCrmWriteSettings, type CrmWriteKind, type CrmWriteSettings } from "@pv/shared";
import type { Env } from "../env.js";
import { insertEventStmt } from "../lib/events.js";
import { newId } from "../lib/ids.js";
import { PhotovateApiError } from "./photovate.js";
import { createPhotovateWriter, isUuid, type PhotovateWriter } from "./photovate-write.js";
import { photovateConfigured } from "./run.js";

const SETTINGS_KEY = "crm_write";
const META_KEY = "crm_write_meta";
const CURSOR_KEY = "crm_write_cursor";
/** Zeitpunkt des Einschaltens: ältere Anfragen werden nie automatisch übertragen. */
const SINCE_KEY = "crm_write_leads_since";
const LOOKBACK_MS = 60_000;
const MAX_ATTEMPTS = 6;
/** Je Minute höchstens so viele Photovate-Aufrufe (Free-Tarif: 50 Unteranfragen je Aufruf). */
const CALL_BUDGET = 30;
const FLAGS_PER_TICK = 5;
/** Nach einem Fehler beim Haken frühestens nach dieser Zeit erneut. */
const FLAG_RETRY_MS = 6 * 3600_000;

export interface CrmWriteRow {
  id: string;
  kind: CrmWriteKind;
  contact_id: string | null;
  lead_id: string | null;
  automation_run_id: string | null;
  payload: string;
  result: string;
  status: "pending" | "done" | "failed" | "skipped" | "cancelled";
  attempts: number;
  last_error: string | null;
  created_by: string | null;
}

type Result = Record<string, unknown>;
type Outcome = { status: "done" | "skipped"; note: string; result: Result };

const parse = (s: string | null | undefined): Record<string, unknown> => {
  try {
    const v = JSON.parse(s ?? "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

// ---------------------------------------------------------------------------
// Einstellungen
// ---------------------------------------------------------------------------

export async function loadCrmWriteSettings(db: D1Database): Promise<CrmWriteSettings> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(SETTINGS_KEY).first<{ value: string }>();
  return normalizeCrmWriteSettings(parse(row?.value));
}

export async function saveCrmWriteSettings(db: D1Database, raw: unknown, by: string, now = new Date()): Promise<CrmWriteSettings> {
  const before = await loadCrmWriteSettings(db);
  const next = normalizeCrmWriteSettings(raw);
  const iso = now.toISOString();
  const stmts = [
    db
      .prepare(`INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
      .bind(SETTINGS_KEY, JSON.stringify(next), iso, by),
    insertEventStmt(db, { type: "crm.write.settings", data: { by, leads: next.leads.enabled, newsletter: next.newsletter.enabled, notes: next.notes.enabled, tasks: next.tasks.enabled } }),
  ];
  // Beim Einschalten nur NEUE Anfragen übertragen (keine alten nachholen).
  if (next.leads.enabled && !before.leads.enabled) {
    for (const key of [CURSOR_KEY, SINCE_KEY])
      stmts.push(
        db
          .prepare(`INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
          .bind(key, iso, iso, by),
      );
  }
  await db.batch(stmts);
  return next;
}

/** Mandant und Land werden einmal gelesen und gemerkt. */
export async function crmWriteMeta(db: D1Database, writer: PhotovateWriter): Promise<{ tenantId: string; countryId: string | null }> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(META_KEY).first<{ value: string }>();
  const m = parse(row?.value);
  if (isUuid(m.tenantId)) return { tenantId: m.tenantId, countryId: isUuid(m.countryId) ? m.countryId : null };
  const tenantId = await writer.tenantId();
  const countryId = await writer.countryId("DE");
  const iso = new Date().toISOString();
  await db
    .prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .bind(META_KEY, JSON.stringify({ tenantId, countryId }), iso)
    .run();
  return { tenantId, countryId };
}

// ---------------------------------------------------------------------------
// Warteschlange
// ---------------------------------------------------------------------------

export interface EnqueueInput {
  kind: CrmWriteKind;
  contactId: string | null;
  leadId?: string | null;
  runId?: string | null;
  payload?: Record<string, unknown>;
  dedupeKey?: string | null;
  createdBy: string;
}

/** Legt einen Vorgang an (doppelter dedupeKey → vorhandener Vorgang). */
export async function enqueueCrmWrite(db: D1Database, w: EnqueueInput, now = new Date()): Promise<{ id: string; created: boolean }> {
  const id = newId();
  const iso = now.toISOString();
  const r = await db
    .prepare(
      `INSERT INTO crm_writes (id, kind, contact_id, lead_id, automation_run_id, payload, status, next_attempt_at, dedupe_key, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?) ON CONFLICT (dedupe_key) DO NOTHING`,
    )
    .bind(id, w.kind, w.contactId, w.leadId ?? null, w.runId ?? null, JSON.stringify(w.payload ?? {}), iso, w.dedupeKey ?? null, w.createdBy, iso, iso)
    .run();
  if (r.meta.changes) return { id, created: true };
  const existing = await db.prepare(`SELECT id FROM crm_writes WHERE dedupe_key = ?`).bind(w.dedupeKey ?? "").first<{ id: string }>();
  return { id: existing?.id ?? id, created: false };
}

/** Fehlgeschlagenen/übersprungenen Vorgang erneut einreihen. */
export async function retryCrmWrite(db: D1Database, id: string, now = new Date()): Promise<boolean> {
  const iso = now.toISOString();
  const r = await db
    .prepare(`UPDATE crm_writes SET status = 'pending', attempts = 0, next_attempt_at = ?, last_error = NULL, updated_at = ? WHERE id = ? AND status IN ('failed', 'skipped', 'cancelled')`)
    .bind(iso, iso, id)
    .run();
  return !!r.meta.changes;
}

export async function cancelCrmWrite(db: D1Database, id: string, now = new Date()): Promise<boolean> {
  const iso = now.toISOString();
  const r = await db
    .prepare(`UPDATE crm_writes SET status = 'cancelled', next_attempt_at = NULL, updated_at = ? WHERE id = ? AND status IN ('pending', 'failed')`)
    .bind(iso, id)
    .run();
  return !!r.meta.changes;
}

/** Führt einen Vorgang aus und speichert das Ergebnis. */
export async function processCrmWrite(env: Env, writer: PhotovateWriter, id: string, now = new Date()): Promise<CrmWriteRow | null> {
  const db = env.DB;
  const row = await db.prepare(`SELECT * FROM crm_writes WHERE id = ?`).bind(id).first<CrmWriteRow>();
  if (!row || row.status !== "pending") return row;
  const iso = now.toISOString();
  // Reservieren (ein zweiter Takt nimmt ihn so nicht gleichzeitig).
  const lease = await db
    .prepare(`UPDATE crm_writes SET next_attempt_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'`)
    .bind(new Date(now.getTime() + 5 * 60_000).toISOString(), iso, id)
    .run();
  if (!lease.meta.changes) return row;

  const result = parse(row.result);
  const progress = async (patch: Result) => {
    Object.assign(result, patch);
    await db.prepare(`UPDATE crm_writes SET result = ?, updated_at = ? WHERE id = ?`).bind(JSON.stringify(result), new Date().toISOString(), id).run();
  };
  try {
    const settings = await loadCrmWriteSettings(db);
    let out: Outcome;
    if (row.created_by === "auto" && !autoAllowed(settings, row.kind)) out = { status: "skipped", note: "Bereich inzwischen ausgeschaltet", result };
    else {
      const m = await crmWriteMeta(db, writer);
      out =
        row.kind === "lead"
          ? await writeLead(env, writer, m, row, settings, result, progress)
          : row.kind === "newsletter_flag"
            ? await writeFlag(env, writer, row, now)
            : row.kind === "note"
              ? await writeNote(env, writer, m, row)
              : await writeTask(writer, m, row);
    }
    const done = new Date().toISOString();
    await db.batch([
      db
        .prepare(`UPDATE crm_writes SET status = ?, result = ?, last_error = ?, attempts = attempts + 1, next_attempt_at = NULL, done_at = ?, updated_at = ? WHERE id = ?`)
        .bind(out.status, JSON.stringify({ ...result, ...out.result }), out.note, done, done, id),
      insertEventStmt(db, { type: `crm.write.${out.status}`, contactId: row.contact_id, data: { writeId: id, kind: row.kind, note: out.note } }),
    ]);
  } catch (e) {
    const err = e instanceof PhotovateApiError ? e : new PhotovateApiError(0, e instanceof Error ? e.message : String(e), true);
    const attempts = row.attempts + 1;
    const final = !err.retryable || attempts >= MAX_ATTEMPTS;
    const later = new Date(now.getTime() + Math.min(60, 2 ** attempts) * 60_000).toISOString();
    if (final && row.kind === "lead") await cleanupLead(writer, result);
    if (row.kind === "newsletter_flag" && row.contact_id) {
      await db.prepare(`UPDATE contacts SET crm_flag_attempt_at = ? WHERE id = ?`).bind(iso, row.contact_id).run();
    }
    await db.batch([
      db
        .prepare(`UPDATE crm_writes SET status = ?, attempts = ?, next_attempt_at = ?, last_error = ?, result = ?, updated_at = ? WHERE id = ?`)
        .bind(final ? "failed" : "pending", attempts, final ? null : later, err.message.slice(0, 500), JSON.stringify(result), iso, id),
      ...(final ? [insertEventStmt(db, { type: "crm.write.failed", contactId: row.contact_id, data: { writeId: id, kind: row.kind, error: err.message.slice(0, 200) } })] : []),
    ]);
  }
  return db.prepare(`SELECT * FROM crm_writes WHERE id = ?`).bind(id).first<CrmWriteRow>();
}

function autoAllowed(s: CrmWriteSettings, kind: CrmWriteKind): boolean {
  return kind === "lead" ? s.leads.enabled : kind === "newsletter_flag" ? s.newsletter.enabled : kind === "note" ? s.notes.enabled : s.tasks.enabled;
}

// ---------------------------------------------------------------------------
// Anfrage → Photovate-Lead
// ---------------------------------------------------------------------------

interface LeadRow {
  id: string;
  source: string;
  form_name: string | null;
  campaign_name: string | null;
  click_id_type: string | null;
  utm: string;
  is_test: number;
  raw_payload: string;
  contact_data: string | null;
  contact_id: string | null;
  crm_lead_id: string | null;
  received_at: string;
  c_photovate_id: string | null;
  c_first_name: string | null;
  c_last_name: string | null;
  c_company: string | null;
  c_email: string | null;
  c_phone: string | null;
  c_street: string | null;
  c_postal_code: string | null;
  c_city: string | null;
}

const clean = (v: unknown, max = 200): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

function berlinTime(iso: string): string {
  return new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
}

/** Text für die Photovate-Notiz zu einer Anfrage (Herkunft, Nachricht, Interessen, Kampagne). */
export function leadSummary(l: Pick<LeadRow, "source" | "form_name" | "campaign_name" | "click_id_type" | "utm" | "raw_payload" | "received_at" | "contact_data">, heading: string): string {
  const raw = parse(l.raw_payload);
  const utm = parse(l.utm);
  const f = parse(l.contact_data);
  const lines: string[] = [heading, ""];
  lines.push(`Eingang: ${berlinTime(l.received_at)}`);
  lines.push(`Herkunft: ${LEAD_SOURCE_LABEL[l.source] ?? l.source}${l.form_name ? ` – ${l.form_name}` : ""}`);
  if (l.campaign_name) lines.push(`Kampagne: ${l.campaign_name}`);
  const u = ["utm_source", "utm_medium", "utm_campaign"].map((k) => clean(utm[k], 80)).filter(Boolean);
  if (u.length) lines.push(`UTM: ${u.join(" / ")}`);
  if (l.click_id_type) lines.push(`Werbeklick: ${l.click_id_type}`);
  const company = clean(f.company);
  if (company) lines.push(`Firma: ${company}`);
  if (Array.isArray(raw.interests)) {
    const i = raw.interests.filter((x): x is string => typeof x === "string").join(", ");
    if (i) lines.push(`Interesse: ${i}`);
  }
  const message = clean(raw.message, 3000);
  if (message) lines.push("", "Nachricht:", message);
  // Antworten aus Lead-Formularen (Google/Meta), ohne Kontaktfelder.
  if (raw.answers && typeof raw.answers === "object" && !Array.isArray(raw.answers)) {
    const a = Object.entries(raw.answers as Record<string, unknown>)
      .map(([q, v]) => [clean(q, 120), clean(v, 300)])
      .filter(([q, v]) => q && v)
      .slice(0, 15);
    if (a.length) lines.push("", ...a.map(([q, v]) => `${q}: ${v}`));
  }
  lines.push("", "– übertragen aus dem Marketing Cockpit");
  return lines.join("\n").slice(0, 6000);
}

function sourceInfo(l: LeadRow): string {
  const parts = [`MC: ${LEAD_SOURCE_LABEL[l.source] ?? l.source}`];
  if (l.form_name) parts.push(l.form_name);
  if (l.campaign_name) parts.push(`Kampagne ${l.campaign_name}`);
  return parts.join(" · ").slice(0, 250);
}

async function writeLead(
  env: Env,
  writer: PhotovateWriter,
  m: { tenantId: string; countryId: string | null },
  row: CrmWriteRow,
  settings: CrmWriteSettings,
  result: Result,
  progress: (p: Result) => Promise<void>,
): Promise<Outcome> {
  const db = env.DB;
  const l = await db
    .prepare(
      `SELECT l.id, l.source, l.form_name, l.campaign_name, l.click_id_type, l.utm, l.is_test, l.raw_payload, l.contact_data, l.contact_id, l.crm_lead_id, l.received_at,
              c.photovate_id AS c_photovate_id, c.first_name AS c_first_name, c.last_name AS c_last_name, c.company AS c_company,
              c.email AS c_email, c.phone AS c_phone, c.street AS c_street, c.postal_code AS c_postal_code, c.city AS c_city
       FROM leads l LEFT JOIN contacts c ON c.id = l.contact_id WHERE l.id = ?`,
    )
    .bind(row.lead_id ?? "")
    .first<LeadRow>();
  if (!l) return { status: "skipped", note: "Anfrage nicht mehr vorhanden", result };
  if (l.is_test) return { status: "skipped", note: "Test-Anfrage – nicht übertragen", result };
  if (l.crm_lead_id) return { status: "done", note: "Bereits als Photovate-Lead angelegt", result: { leadId: l.crm_lead_id } };
  const iso = new Date().toISOString();

  // 1. Kontakt gibt es in Photovate schon → Notiz am Kontakt.
  if (l.c_photovate_id && !result.leadId) {
    if (!settings.leads.noteForExisting && row.created_by === "auto") return { status: "skipped", note: "Kontakt ist schon in Photovate (Notiz ausgeschaltet)", result };
    const noteId = (result.noteId as string | undefined) ?? (await writer.createNote({ tenantId: m.tenantId, table: "contacts", recordId: l.c_photovate_id, text: leadSummary(l, "Neue Anfrage (Bestandskontakt)") }));
    await db.prepare(`UPDATE leads SET status = 'synced', updated_at = ? WHERE id = ?`).bind(iso, l.id).run();
    return { status: "done", note: "Kontakt ist schon in Photovate → Notiz am Kontakt", result: { noteId, target: "contacts", recordId: l.c_photovate_id } };
  }

  // 2. Offener Photovate-Lead aus einer früheren Anfrage desselben Kontakts → Notiz dort.
  if (l.contact_id && !result.leadId && !result.personId) {
    const prev = await db
      .prepare(`SELECT crm_lead_id FROM leads WHERE contact_id = ? AND crm_lead_id IS NOT NULL AND id <> ? ORDER BY received_at DESC LIMIT 1`)
      .bind(l.contact_id, l.id)
      .first<{ crm_lead_id: string }>();
    if (prev) {
      const status = await writer.leadStatus(prev.crm_lead_id);
      if (status === "open" || status === "resubmission") {
        const noteId = (result.noteId as string | undefined) ?? (await writer.createNote({ tenantId: m.tenantId, table: "leads", recordId: prev.crm_lead_id, text: leadSummary(l, "Weitere Anfrage desselben Kontakts") }));
        await db.prepare(`UPDATE leads SET crm_lead_id = ?, status = 'synced', updated_at = ? WHERE id = ?`).bind(prev.crm_lead_id, iso, l.id).run();
        return { status: "done", note: "Offener Photovate-Lead vorhanden → Notiz am Lead", result: { noteId, leadId: prev.crm_lead_id, target: "leads" } };
      }
    }
  }

  // 3. Neuer Lead: Person → Anschrift → Lead → Notiz.
  const f = parse(l.contact_data);
  const pick = (k: string, fallback: string | null) => clean(f[k]) ?? fallback;
  const firstName = pick("first_name", l.c_first_name) ?? "";
  const lastName = pick("last_name", l.c_last_name) ?? pick("company", l.c_company) ?? "(ohne Namen)";
  const email = pick("email", l.c_email);
  const phone = pick("phone", l.c_phone);
  if (!email && !phone) return { status: "skipped", note: "Anfrage ohne E-Mail und Telefon", result };
  if (!result.personId) await progress({ personId: await writer.createPerson({ tenantId: m.tenantId, firstName, lastName }) });
  if (!result.addressId)
    await progress({
      addressId: await writer.createAddress({
        tenantId: m.tenantId,
        street: pick("street", l.c_street),
        postalCode: pick("postal_code", l.c_postal_code),
        city: pick("city", l.c_city),
        countryId: m.countryId,
      }),
    });
  if (!result.leadId)
    await progress({
      leadId: await writer.createLead({
        tenantId: m.tenantId,
        personId: result.personId as string,
        addressId: result.addressId as string,
        email,
        phone,
        sourceId: settings.leads.sources[l.source] ?? null,
        sourceInfo: sourceInfo(l),
      }),
    });
  await db.prepare(`UPDATE leads SET crm_lead_id = ?, status = 'synced', updated_at = ? WHERE id = ?`).bind(result.leadId, iso, l.id).run();
  let note = "Photovate-Lead angelegt";
  if (!result.noteId) {
    try {
      await progress({ noteId: await writer.createNote({ tenantId: m.tenantId, table: "leads", recordId: result.leadId as string, text: leadSummary(l, "Anfrage aus dem Marketing Cockpit") }) });
    } catch (e) {
      note += ` (Notiz mit Nachricht fehlgeschlagen: ${e instanceof Error ? e.message.slice(0, 150) : "Fehler"})`;
    }
  }
  return { status: "done", note, result: { target: "leads" } };
}

/** Bricht das Anlegen endgültig ab: halb angelegte Person/Anschrift wieder entfernen (nur wenn noch kein Lead daran hängt). */
async function cleanupLead(writer: PhotovateWriter, result: Result): Promise<void> {
  if (result.leadId) return;
  if (isUuid(result.addressId)) await writer.deleteQuietly("addresses", result.addressId);
  if (isUuid(result.personId)) await writer.deleteQuietly("persons", result.personId);
  delete result.addressId;
  delete result.personId;
}

// ---------------------------------------------------------------------------
// Newsletter-Haken
// ---------------------------------------------------------------------------

/** Sollwert des Hakens nach unserem Status (null = nichts ändern). */
export function flagTarget(status: string): boolean | null {
  if (status === "subscribed") return true;
  if (status === "unsubscribed" || status === "bounced" || status === "complained") return false;
  return null;
}

async function writeFlag(env: Env, writer: PhotovateWriter, row: CrmWriteRow, now: Date): Promise<Outcome> {
  const db = env.DB;
  const c = await db
    .prepare(`SELECT photovate_id, status, email, crm_newsletter_flag FROM contacts WHERE id = ?`)
    .bind(row.contact_id ?? "")
    .first<{ photovate_id: string | null; status: string; email: string | null; crm_newsletter_flag: number }>();
  if (!c) return { status: "skipped", note: "Kontakt gelöscht", result: {} };
  if (!c.photovate_id) return { status: "skipped", note: "Kontakt ist nicht in Photovate", result: {} };
  let value = flagTarget(c.status);
  // Gesperrte Adresse nie als „Newsletter ja“ melden.
  if (value && c.email && (await db.prepare(`SELECT 1 FROM suppressions WHERE channel = 'email' AND address = ?`).bind(c.email.toLowerCase()).first())) value = false;
  if (value === null) return { status: "skipped", note: "Keine Einwilligung und keine Abmeldung – Haken bleibt unverändert", result: {} };
  if (!value && c.crm_newsletter_flag === 0) return { status: "skipped", note: "Adresse gesperrt – Haken ist schon aus", result: {} };
  await writer.setNewsletterFlag(c.photovate_id, value);
  await db
    .prepare(`UPDATE contacts SET crm_newsletter_flag = ?, crm_flag_attempt_at = ? WHERE id = ?`)
    .bind(value ? 1 : 0, now.toISOString(), row.contact_id)
    .run();
  return { status: "done", note: value ? "Haken „Newsletter“ gesetzt" : "Haken „Newsletter“ entfernt", result: { value } };
}

// ---------------------------------------------------------------------------
// Notiz und Aufgabe
// ---------------------------------------------------------------------------

/** Wohin eine Notiz gehört: Photovate-Kontakt, sonst der Photovate-Lead des Kontakts. */
export async function noteTarget(db: D1Database, contactId: string | null): Promise<{ table: "contacts" | "leads"; id: string } | null> {
  if (!contactId) return null;
  const c = await db.prepare(`SELECT photovate_id FROM contacts WHERE id = ?`).bind(contactId).first<{ photovate_id: string | null }>();
  if (c?.photovate_id) return { table: "contacts", id: c.photovate_id };
  const l = await db
    .prepare(`SELECT crm_lead_id FROM leads WHERE contact_id = ? AND crm_lead_id IS NOT NULL ORDER BY received_at DESC LIMIT 1`)
    .bind(contactId)
    .first<{ crm_lead_id: string }>();
  return l ? { table: "leads", id: l.crm_lead_id } : null;
}

async function writeNote(env: Env, writer: PhotovateWriter, m: { tenantId: string }, row: CrmWriteRow): Promise<Outcome> {
  const p = parse(row.payload);
  const text = clean(p.text, 6000);
  if (!text) return { status: "skipped", note: "Notiz ohne Text", result: {} };
  const target = await noteTarget(env.DB, row.contact_id);
  if (!target) return { status: "skipped", note: "Kontakt ist nicht in Photovate (auch kein Photovate-Lead)", result: {} };
  const noteId = await writer.createNote({ tenantId: m.tenantId, table: target.table, recordId: target.id, text });
  return { status: "done", note: target.table === "contacts" ? "Notiz am Photovate-Kontakt angelegt" : "Notiz am Photovate-Lead angelegt", result: { noteId, target: target.table, recordId: target.id } };
}

async function writeTask(writer: PhotovateWriter, m: { tenantId: string }, row: CrmWriteRow): Promise<Outcome> {
  const p = parse(row.payload);
  const title = clean(p.title, 200);
  if (!title) return { status: "skipped", note: "Aufgabe ohne Titel", result: {} };
  const priority = p.priority === "low" || p.priority === "high" ? p.priority : "medium";
  const dueDate = typeof p.dueDate === "string" && !Number.isNaN(Date.parse(p.dueDate)) ? new Date(p.dueDate).toISOString() : null;
  const t = await writer.createTask({
    tenantId: m.tenantId,
    title,
    description: clean(p.description, 6000),
    dueDate,
    priority,
    assignedTo: isUuid(p.assignedTo) ? p.assignedTo : null,
    dealId: isUuid(p.dealId) ? p.dealId : null,
  });
  return { status: "done", note: `Aufgabe ${t.taskNumber} angelegt`, result: { taskId: t.id, taskNumber: t.taskNumber } };
}

/** Fälligkeit: nach n Werktagen (Mo–Fr), 17:00 deutscher Zeit ≈ 16:00 UTC. */
export function dueDateAfterBusinessDays(n: number, from = new Date()): string {
  // Werktage auf dem deutschen Kalendertag zählen, Fälligkeit 17:00 Uhr deutscher Zeit (Sommer-/Winterzeit).
  const [y, m, day] = berlinDate(from).split("-").map(Number) as [number, number, number];
  const d = new Date(Date.UTC(y, m - 1, day, 12, 0, 0));
  let left = Math.max(0, Math.min(60, Math.round(n)));
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) left--;
  }
  const noon = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12, 0, 0));
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 17 - berlinOffsetHours(noon), 0, 0)).toISOString();
}

// ---------------------------------------------------------------------------
// Minuten-Takt
// ---------------------------------------------------------------------------

/** Neue Anfragen seit dem Cursor vormerken (Index events(type, occurred_at)). */
async function intakeLeads(db: D1Database, now: Date): Promise<number> {
  const iso = now.toISOString();
  const rows = await db.prepare(`SELECT key, value FROM settings WHERE key IN (?, ?)`).bind(CURSOR_KEY, SINCE_KEY).all<{ key: string; value: string }>();
  const cur = rows.results.find((r) => r.key === CURSOR_KEY);
  const cursor = cur?.value ?? iso;
  const since = rows.results.find((r) => r.key === SINCE_KEY)?.value ?? cursor;
  const events = await db
    .prepare(`SELECT contact_id, data, occurred_at FROM events WHERE type = 'lead.received' AND occurred_at >= ? ORDER BY occurred_at LIMIT 50`)
    .bind(new Date(Date.parse(cursor) - LOOKBACK_MS).toISOString())
    .all<{ contact_id: string | null; data: string; occurred_at: string }>();
  let newest = cursor;
  let n = 0;
  for (const e of events.results) {
    if (e.occurred_at > newest) newest = e.occurred_at;
    if (e.occurred_at < since) continue;
    const d = parse(e.data);
    if (d.isTest || typeof d.leadId !== "string" || !e.contact_id) continue;
    const r = await enqueueCrmWrite(db, { kind: "lead", contactId: e.contact_id, leadId: d.leadId, dedupeKey: `lead:${d.leadId}`, createdBy: "auto" }, now);
    if (r.created) n++;
  }
  if (newest !== cur?.value) {
    await db
      .prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
      .bind(CURSOR_KEY, newest, iso)
      .run();
  }
  return n;
}

/** Bedingung = Teilindex idx_contacts_flag_due (Migration 0024). Ohne INDEXED BY wählt SQLite idx_contacts_crm_deleted (≈ Vollscan). */
const FLAG_DUE = `photovate_id IS NOT NULL AND crm_deleted_at IS NULL AND writeback_excluded_at IS NULL
    AND ((status = 'subscribed' AND crm_newsletter_flag = 0)
      OR (status IN ('unsubscribed', 'bounced', 'complained') AND crm_newsletter_flag = 1))`;

async function intakeFlags(db: D1Database, now: Date): Promise<number> {
  const before = new Date(now.getTime() - FLAG_RETRY_MS).toISOString();
  const rows = await db
    .prepare(`SELECT id FROM contacts INDEXED BY idx_contacts_flag_due WHERE ${FLAG_DUE} AND (crm_flag_attempt_at IS NULL OR crm_flag_attempt_at < ?) ORDER BY id LIMIT ?`)
    .bind(before, FLAGS_PER_TICK)
    .all<{ id: string }>();
  const iso = now.toISOString();
  for (const r of rows.results) {
    // Versuch sofort vermerken: ein offener Vorgang je Kontakt.
    await db.prepare(`UPDATE contacts SET crm_flag_attempt_at = ? WHERE id = ?`).bind(iso, r.id).run();
    await enqueueCrmWrite(db, { kind: "newsletter_flag", contactId: r.id, dedupeKey: `flag:${r.id}:${iso}`, createdBy: "auto" }, now);
  }
  return rows.results.length;
}

/** Anzahl Kontakte, deren Haken abweicht (für die Einstellungsseite). */
export { FLAG_DUE };

export async function flagDueCount(db: D1Database): Promise<number> {
  const r = await db.prepare(`SELECT COUNT(*) AS n FROM contacts INDEXED BY idx_contacts_flag_due WHERE ${FLAG_DUE}`).first<{ n: number }>();
  return r?.n ?? 0;
}

export async function runCrmWriteTick(env: Env, opts: { fetch?: (input: string, init?: RequestInit) => Promise<Response>; now?: Date } = {}): Promise<{ queued: number; processed: number } | null> {
  if (!photovateConfigured(env)) return null;
  const db = env.DB;
  const now = opts.now ?? new Date();
  const settings = await loadCrmWriteSettings(db);
  let queued = 0;
  if (settings.leads.enabled) queued += await intakeLeads(db, now);
  if (settings.newsletter.enabled) queued += await intakeFlags(db, now);
  const due = await db
    .prepare(`SELECT id, kind FROM crm_writes WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY next_attempt_at LIMIT 10`)
    .bind(now.toISOString())
    .all<{ id: string; kind: CrmWriteKind }>();
  if (!due.results.length) return { queued, processed: 0 };
  const writer = createPhotovateWriter(env, opts.fetch);
  let processed = 0;
  for (const w of due.results) {
    if (writer.calls >= CALL_BUDGET) break;
    await processCrmWrite(env, writer, w.id, now);
    processed++;
  }
  return { queued, processed };
}
