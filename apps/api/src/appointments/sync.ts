/**
 * Terminbestätigungen: Abgleich mit dem Photovate-Kalender (nur lesend) → Vorschläge zur Freigabe (appointment_notices).
 * NICHTS wird hier gesendet – Senden nur von Hand über routes/appointments.ts.
 *
 * Alle 5 Minuten (bzw. sofort über „Jetzt abgleichen“): geänderte Termine der eingeschalteten Arten ab Lesemarke,
 * dazu Prüfung, ob verfolgte künftige Termine gelöscht wurden. Erster Lauf nach dem Einschalten = Ausgangsstand:
 * vorhandene künftige Termine bekommen KEINE Bestätigung (gelten als bekannt), Verschiebung/Absage/Erinnerung schon.
 * Erinnerungen einmal am Tag ab 8 Uhr für Termine am Folgetag.
 */
import {
  APPT_REMIND_HOUR,
  DEFAULT_APPT_SETTINGS,
  berlinClock,
  berlinDay,
  normalizeAppointmentSettings,
  type AppointmentSettings,
  type ApptKind,
} from "@pv/shared";
import type { Env } from "../env.js";
import { createPhotovateAdapter, type PhotovateAdapter, type PhotovateAppointment } from "../crm/photovate.js";
import { photovateConfigured } from "../mastr/photovate-docs.js";
import { newId } from "../lib/ids.js";

export const APPT_SETTINGS_KEY = "appointment_notify";
const STATE_KEY = "appointment_sync";
const SYNC_EVERY_MS = 5 * 60_000;
const OVERLAP_MS = 10 * 60_000;
const PAGE = 500;
const PLANNED = /^(planned|geplant)$/i;

export interface ApptSyncState {
  /** Lesemarke (updated_at), null = Ausgangsstand noch nicht erfasst */
  cursor: string | null;
  /** Arten, für die der Ausgangsstand erfasst ist */
  baselineTypes: string[];
  lastRunAt: string | null;
  lastError: string | null;
  remindDate: string | null;
  types: { id: string; name: string; deleted: boolean }[];
}

const DEFAULT_STATE: ApptSyncState = { cursor: null, baselineTypes: [], lastRunAt: null, lastError: null, remindDate: null, types: [] };

async function readJson<T>(db: D1Database, key: string): Promise<T | null> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(key).first<{ value: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return null;
  }
}

async function writeJson(db: D1Database, key: string, value: unknown, now: string): Promise<void> {
  await db
    .prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .bind(key, JSON.stringify(value), now)
    .run();
}

export async function loadAppointmentSettings(db: D1Database): Promise<AppointmentSettings> {
  const raw = await readJson<unknown>(db, APPT_SETTINGS_KEY);
  return raw ? normalizeAppointmentSettings(raw) : { ...DEFAULT_APPT_SETTINGS };
}

export async function saveAppointmentSettings(db: D1Database, s: AppointmentSettings, now: string): Promise<void> {
  await writeJson(db, APPT_SETTINGS_KEY, s, now);
}

export async function loadApptSyncState(db: D1Database): Promise<ApptSyncState> {
  return { ...DEFAULT_STATE, ...((await readJson<Partial<ApptSyncState>>(db, STATE_KEY)) ?? {}) };
}

export async function saveApptSyncState(db: D1Database, s: ApptSyncState, now: string): Promise<void> {
  await writeJson(db, STATE_KEY, s, now);
}

interface ApptRow {
  id: string;
  type_id: string | null;
  planned: number;
  start_at: string;
  contact_id: string | null;
  confirmed_start_at: string | null;
  deleted_at: string | null;
}

export interface ApptTickOptions {
  fetch?: typeof fetch;
  now?: Date;
  force?: boolean;
}

export interface ApptTickResult {
  ran: boolean;
  seen: number;
  created: number;
  error?: string;
}

/** Offenen Vorschlag einer Art anlegen bzw. auf die aktuelle Terminzeit bringen. */
async function upsertPending(
  db: D1Database,
  a: { id: string; contact_id: string | null; start_at: string },
  kind: ApptKind,
  prevStartAt: string | null,
  now: string,
): Promise<boolean> {
  const open = await db
    .prepare(`SELECT id FROM appointment_notices WHERE appointment_id = ? AND kind = ? AND status = 'pending' LIMIT 1`)
    .bind(a.id, kind)
    .first<{ id: string }>();
  if (open) {
    await db
      .prepare(`UPDATE appointment_notices SET start_at = ?, prev_start_at = ?, contact_id = ?, error = NULL, updated_at = ? WHERE id = ?`)
      .bind(a.start_at, prevStartAt, a.contact_id, now, open.id)
      .run();
    return false;
  }
  await db
    .prepare(
      `INSERT INTO appointment_notices (id, appointment_id, kind, contact_id, start_at, prev_start_at, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    )
    .bind(newId(), a.id, kind, a.contact_id, a.start_at, prevStartAt, now, now)
    .run();
  return true;
}

async function expirePending(db: D1Database, apptId: string, kinds: ApptKind[], now: string): Promise<void> {
  if (!kinds.length) return;
  await db
    .prepare(
      `UPDATE appointment_notices SET status = 'expired', note = coalesce(note, 'Termin geändert'), updated_at = ?
       WHERE appointment_id = ? AND status = 'pending' AND kind IN (${kinds.map(() => "?").join(",")})`,
    )
    .bind(now, apptId, ...kinds)
    .run();
}

/** Bewertet einen Termin nach einer Änderung und legt passende Vorschläge an. */
async function evaluate(db: D1Database, s: AppointmentSettings, a: ApptRow, nowIso: string): Promise<number> {
  const future = a.start_at > nowIso;
  const enabledType = !!a.type_id && s.typeIds.includes(a.type_id);
  const active = !a.deleted_at && a.planned === 1 && future && enabledType && !!a.contact_id;
  let created = 0;
  if (a.deleted_at) {
    await expirePending(db, a.id, ["new", "move", "remind"], nowIso);
    if (a.confirmed_start_at && future && enabledType && a.contact_id && s.kinds.cancel) {
      if (await upsertPending(db, { ...a, start_at: a.confirmed_start_at }, "cancel", null, nowIso)) created++;
    }
    return created;
  }
  // Wieder da (z. B. Absage zurückgenommen) → offene Absage verfällt
  await expirePending(db, a.id, ["cancel"], nowIso);
  if (!active) {
    await expirePending(db, a.id, ["new", "move", "remind"], nowIso);
    return created;
  }
  if (!a.confirmed_start_at) {
    if (await upsertPending(db, a, "new", null, nowIso)) created++;
    return created;
  }
  if (a.start_at !== a.confirmed_start_at) {
    // Erinnerungen für die alte Zeit verfallen
    await db
      .prepare(`UPDATE appointment_notices SET status = 'expired', note = 'Termin verschoben', updated_at = ? WHERE appointment_id = ? AND kind = 'remind' AND status = 'pending' AND start_at <> ?`)
      .bind(nowIso, a.id, a.start_at)
      .run();
    if (s.kinds.move && (await upsertPending(db, a, "move", a.confirmed_start_at, nowIso))) created++;
  } else {
    await expirePending(db, a.id, ["move"], nowIso); // zurück auf die mitgeteilte Zeit
  }
  return created;
}

async function contactIdsFor(db: D1Database, externalIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(externalIds)];
  for (let i = 0; i < ids.length; i += 80) {
    const part = ids.slice(i, i + 80);
    const r = await db
      .prepare(`SELECT id, photovate_id FROM contacts WHERE photovate_id IN (${part.map(() => "?").join(",")})`)
      .bind(...part)
      .all<{ id: string; photovate_id: string }>();
    for (const c of r.results) out.set(c.photovate_id, c.id);
  }
  return out;
}

/** Übernimmt eine Seite geänderter Termine. baseline = Ausgangsstand (keine Bestätigung für schon bekannte Termine). */
async function applyAppointments(
  db: D1Database,
  adapter: PhotovateAdapter,
  s: AppointmentSettings,
  items: PhotovateAppointment[],
  plannedIds: Set<string>,
  typeNames: Map<string, string>,
  baselineTypes: Set<string>,
  nowIso: string,
): Promise<number> {
  if (!items.length) return 0;
  const [contacts, locations] = await Promise.all([
    contactIdsFor(db, items.map((a) => a.contactExternalId).filter((x): x is string => !!x)),
    adapter.appointmentLocations(items.map((a) => a.id)),
  ]);
  let created = 0;
  for (const it of items) {
    const contactId = it.contactExternalId ? (contacts.get(it.contactExternalId) ?? null) : null;
    const planned = it.statusId && plannedIds.has(it.statusId) ? 1 : 0;
    const prev = await db.prepare(`SELECT confirmed_start_at FROM crm_appointments WHERE id = ?`).bind(it.id).first<{ confirmed_start_at: string | null }>();
    const isBaseline = !prev && !!it.typeId && baselineTypes.has(it.typeId);
    const confirmed = prev ? prev.confirmed_start_at : isBaseline && planned && it.startAt > nowIso ? it.startAt : null;
    await db
      .prepare(
        `INSERT INTO crm_appointments (id, type_id, type_name, planned, start_at, end_at, all_day, location, deal_id, order_id, number, contact_id, crm_updated_at, confirmed_start_at, deleted_at, first_seen_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
         ON CONFLICT(id) DO UPDATE SET type_id = excluded.type_id, type_name = excluded.type_name, planned = excluded.planned, start_at = excluded.start_at,
           end_at = excluded.end_at, all_day = excluded.all_day, location = excluded.location, deal_id = excluded.deal_id, order_id = excluded.order_id,
           number = excluded.number, contact_id = excluded.contact_id, crm_updated_at = excluded.crm_updated_at, deleted_at = NULL, updated_at = excluded.updated_at`,
      )
      .bind(
        it.id,
        it.typeId,
        (it.typeId ? typeNames.get(it.typeId) : null) ?? it.typeName,
        planned,
        it.startAt,
        it.endAt,
        it.allDay ? 1 : 0,
        locations.get(it.id) ?? null,
        it.dealId,
        it.orderId,
        it.number,
        contactId,
        it.updatedAt,
        confirmed,
        nowIso,
        nowIso,
      )
      .run();
    if (isBaseline) continue;
    created += await evaluate(
      db,
      s,
      { id: it.id, type_id: it.typeId, planned, start_at: it.startAt, contact_id: contactId, confirmed_start_at: confirmed, deleted_at: null },
      nowIso,
    );
  }
  return created;
}

/** Erinnerungen für Termine am Folgetag (deutsche Zeit). */
async function createReminders(db: D1Database, s: AppointmentSettings, now: Date): Promise<number> {
  if (!s.kinds.remind || !s.typeIds.length) return 0;
  const tomorrow = berlinDay(new Date(now.getTime() + 86_400_000).toISOString());
  // Zeitfenster großzügig (±1 Tag in UTC), dann genau nach deutschem Kalendertag filtern
  const from = new Date(now.getTime()).toISOString();
  const to = new Date(now.getTime() + 3 * 86_400_000).toISOString();
  const rows = await db
    .prepare(
      `SELECT id, contact_id, start_at, type_id FROM crm_appointments
       WHERE start_at > ? AND start_at < ? AND deleted_at IS NULL AND planned = 1 AND contact_id IS NOT NULL
         AND type_id IN (${s.typeIds.map(() => "?").join(",")})`,
    )
    .bind(from, to, ...s.typeIds)
    .all<{ id: string; contact_id: string; start_at: string }>();
  let created = 0;
  const nowIso = now.toISOString();
  for (const r of rows.results) {
    if (berlinDay(r.start_at) !== tomorrow) continue;
    const res = await db
      .prepare(
        `INSERT OR IGNORE INTO appointment_notices (id, appointment_id, kind, contact_id, start_at, status, created_at, updated_at)
         VALUES (?, ?, 'remind', ?, ?, 'pending', ?, ?)`,
      )
      .bind(newId(), r.id, r.contact_id, r.start_at, nowIso, nowIso)
      .run();
    created += res.meta.changes ?? 0;
  }
  return created;
}

/** Ein Abgleich. Ohne Einschalten oder Photovate-Zugang passiert nichts. */
export async function runAppointmentTick(env: Env, opts: ApptTickOptions = {}): Promise<ApptTickResult> {
  const db = env.DB;
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();
  const s = await loadAppointmentSettings(db);
  if (!s.enabled || !s.typeIds.length || (!opts.fetch && !photovateConfigured(env))) return { ran: false, seen: 0, created: 0 };
  const state = await loadApptSyncState(db);
  if (!opts.force && state.lastRunAt && now.getTime() - Date.parse(state.lastRunAt) < SYNC_EVERY_MS) {
    return { ran: false, seen: 0, created: 0 };
  }

  // Abgelaufene Vorschläge (Termin vorbei) – günstig über den Index
  await db
    .prepare(`UPDATE appointment_notices SET status = 'expired', note = coalesce(note, 'Termin vorbei'), updated_at = ? WHERE status = 'pending' AND start_at < ?`)
    .bind(nowIso, nowIso)
    .run();

  const adapter = createPhotovateAdapter(env, opts.fetch);
  let seen = 0;
  let created = 0;
  try {
    const [types, statuses] = await Promise.all([adapter.listAppointmentTypes(), adapter.listAppointmentStatuses()]);
    const plannedIds = new Set(statuses.filter((x) => PLANNED.test(x.status)).map((x) => x.id));
    const typeNames = new Map(types.map((t) => [t.id, t.name]));
    state.types = types;

    // Neu eingeschaltete Arten: Ausgangsstand (künftige Termine) erfassen
    const newTypes = s.typeIds.filter((t) => !state.baselineTypes.includes(t));
    if (newTypes.length) {
      const base = new Set(newTypes);
      // Ausgangsstand: alle künftigen Termine dieser Arten (live wenige Dutzend)
      const items = await adapter.listAppointments({ typeIds: newTypes, startFrom: nowIso, updatedSince: null, limit: 1000 });
      const fresh = [];
      for (const it of items) if (!(await db.prepare(`SELECT 1 AS x FROM crm_appointments WHERE id = ?`).bind(it.id).first())) fresh.push(it);
      seen += items.length;
      await applyAppointments(db, adapter, s, fresh, plannedIds, typeNames, base, nowIso);
      state.baselineTypes = [...new Set([...state.baselineTypes.filter((t) => s.typeIds.includes(t)), ...newTypes])];
      if (!state.cursor) state.cursor = nowIso;
    }

    // Änderungen seit der Lesemarke
    const since = new Date(Date.parse(state.cursor ?? nowIso) - OVERLAP_MS).toISOString();
    const changed = await adapter.listAppointments({ typeIds: s.typeIds, updatedSince: since, limit: PAGE });
    seen += changed.length;
    created += await applyAppointments(db, adapter, s, changed, plannedIds, typeNames, new Set(), nowIso);
    const maxUpdated = changed.reduce((m, a) => (a.updatedAt > m ? a.updatedAt : m), state.cursor ?? "");
    if (maxUpdated) state.cursor = maxUpdated;

    // Gelöschte Termine erkennen (nur künftige, verfolgte)
    const tracked = await db
      .prepare(`SELECT id FROM crm_appointments WHERE start_at > ? AND deleted_at IS NULL ORDER BY start_at LIMIT 300`)
      .bind(nowIso)
      .all<{ id: string }>();
    if (tracked.results.length) {
      const exists = await adapter.existingAppointmentIds(tracked.results.map((r) => r.id));
      for (const r of tracked.results) {
        if (exists.has(r.id)) continue;
        await db.prepare(`UPDATE crm_appointments SET deleted_at = ?, updated_at = ? WHERE id = ?`).bind(nowIso, nowIso, r.id).run();
        const a = await db
          .prepare(`SELECT id, type_id, planned, start_at, contact_id, confirmed_start_at, deleted_at FROM crm_appointments WHERE id = ?`)
          .bind(r.id)
          .first<ApptRow>();
        if (a) created += await evaluate(db, s, a, nowIso);
      }
    }

    // Erinnerungen am Vortag (einmal am Tag ab 8 Uhr)
    const clock = berlinClock(now);
    if (clock.minutes >= APPT_REMIND_HOUR * 60 && state.remindDate !== clock.date) {
      created += await createReminders(db, s, now);
      state.remindDate = clock.date;
    }
    state.lastError = null;
  } catch (e) {
    state.lastError = (e instanceof Error ? e.message : String(e)).slice(0, 300);
  }
  state.lastRunAt = nowIso;
  await saveApptSyncState(db, state, nowIso);
  return { ran: true, seen, created, ...(state.lastError ? { error: state.lastError } : {}) };
}
