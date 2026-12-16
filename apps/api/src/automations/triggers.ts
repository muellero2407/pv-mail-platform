/**
 * Auslöser, die selbst suchen (nicht aus einem einzelnen Ereignis entstehen):
 *  - Stichtag (date.reached): einmal am Tag ab 9 Uhr je Automation; findet Kontakte, deren Datum heute „fällig“ ist,
 *    und legt je Kontakt ein Ereignis date.reached {automationId, …} an. Die Aufnahme in intakeEvents startet den Durchlauf.
 *  - Kommt neu in Zielgruppe (segment.entered): stündlich je Automation; vergleicht die Mitglieder mit der letzten Prüfung.
 *  - Website-Besuch (web.visit): liest neue Seitenaufrufe (web_visits) ab einer Lesemarke und startet direkt.
 * Dazu die Vorschau für die Oberfläche (wie viele Kontakte wann).
 */
import {
  ANNIVERSARY_HOUR,
  describeDateTrigger,
  eegEndDate,
  isCustomFieldRef,
  isLeapYear,
  monthDayKeys,
  nextTriggerDay,
  normalizeDefinition,
  normalizeTriggerConfig,
  sourceDatesFor,
  DATE_SOURCE_LABEL,
  type DateTriggerConfig,
  type SegmentDefinition,
  type TriggerConfig,
} from "@pv/shared";
import type { Env } from "../env.js";
import { insertEventStmt } from "../lib/events.js";
import { conditionWhere, loadSegmentContext } from "../segments/query.js";
import { loadCustomFields } from "../custom-fields/store.js";
import { berlinParts } from "./anniversaries.js";
import { startRun, type AutomationRow } from "./engine.js";

const MAX_MATCHES = 5000;
const SEGMENT_CHECK_MS = 60 * 60_000;
const AUTOMATIONS_PER_TICK = 3;
const WEB_CURSOR_KEY = "web_trigger_cursor";
const WEB_BATCH = 100;

function safeJson(s: string | null | undefined): unknown {
  try {
    return s ? JSON.parse(s) : {};
  } catch {
    return {};
  }
}

async function runBatches(db: D1Database, stmts: D1PreparedStatement[]) {
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
}

/** Bedingung „ist in Zielgruppe X“ (ohne Empfänger-Grundregel) für `FROM contacts c`. */
export async function segmentFilter(db: D1Database, segmentId: string): Promise<{ sql: string; params: unknown[] }> {
  const def: SegmentDefinition = { version: 1, match: "all", rules: [{ field: "in_segment", op: "in", values: [segmentId] }] };
  return conditionWhere(def, await loadSegmentContext(db, def));
}

/** Aus einer Kontaktliste nur die in der Zielgruppe (in Päckchen, D1 erlaubt 100 Parameter je Abfrage). */
async function keepInSegment(db: D1Database, ids: string[], segmentId: string): Promise<Set<string>> {
  const f = await segmentFilter(db, segmentId);
  const chunk = Math.max(1, 99 - f.params.length);
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += chunk) {
    const part = ids.slice(i, i + chunk);
    const rows = await db
      .prepare(`SELECT c.id FROM contacts c WHERE c.id IN (${part.map(() => "?").join(", ")}) AND (${f.sql})`)
      .bind(...part, ...f.params)
      .all<{ id: string }>();
    for (const r of rows.results) out.add(r.id);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Stichtag
// ---------------------------------------------------------------------------

export interface DateMatch {
  id: string;
  /** Datum am Kontakt (bei EEG-Ende: das errechnete Ende). */
  date: string;
  /** Diesjähriger Anlass (einmalig: = date). */
  occurrence: string;
  years: number | null;
}

/** Jährlich: Anlass in einem der heute fälligen Tage (29.02. → 28.02. in Nicht-Schaltjahren), frühestens nach einem Jahr. */
function yearlyOccurrence(d: string, due: string[]): { occurrence: string; years: number } | null {
  const md = d.slice(5);
  for (const o of due) {
    const oy = Number(o.slice(0, 4));
    const dy = Number(d.slice(0, 4));
    if (oy <= dy) continue;
    if (o.slice(5) === md || (md === "02-29" && o.slice(5) === "02-28" && !isLeapYear(oy))) return { occurrence: o, years: oy - dy };
  }
  return null;
}

/** Kontakte, für die der Stichtag HEUTE erreicht ist. */
export async function findDateMatches(db: D1Database, cfg: DateTriggerConfig, today: string): Promise<DateMatch[]> {
  const due = sourceDatesFor(today, cfg);
  if (!due.length) return [];
  const yearly = cfg.repeat === "yearly";
  const out: DateMatch[] = [];
  const take = (rows: { id: string; d: string | null }[]) => {
    for (const r of rows) {
      const d = r.d?.slice(0, 10) ?? "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
      if (!yearly) {
        if (due.includes(d)) out.push({ id: r.id, date: d, occurrence: d, years: null });
        continue;
      }
      const y = yearlyOccurrence(d, due);
      if (y) out.push({ id: r.id, date: d, ...y });
    }
  };
  const mds = yearly ? monthDayKeys(due) : [...new Set(due.map((d) => d.slice(5)))];
  const ph = (n: number) => Array.from({ length: n }, () => "?").join(", ");

  if (cfg.source === "eeg_end") {
    for (const d of due) {
      if (d.slice(5) !== "12-31") continue;
      const y = Number(d.slice(0, 4)) - 20;
      const rows = await db
        .prepare(
          `SELECT id FROM contacts INDEXED BY idx_contacts_plant_commissioned
           WHERE plant_commissioned IS NOT NULL AND plant_commissioned >= ? AND plant_commissioned < ? AND crm_deleted_at IS NULL LIMIT ?`,
        )
        .bind(`${y}-01-01`, `${y + 1}-01-01`, MAX_MATCHES)
        .all<{ id: string }>();
      for (const r of rows.results) out.push({ id: r.id, date: d, occurrence: d, years: null });
    }
    return out;
  }
  if (cfg.source === "birth_date" || cfg.source === "plant_commissioned") {
    const col = cfg.source;
    const idx = col === "birth_date" ? "idx_contacts_birthday_md" : "idx_contacts_plant_md";
    const rows = await db
      .prepare(`SELECT id, ${col} AS d FROM contacts INDEXED BY ${idx} WHERE ${col} IS NOT NULL AND substr(${col}, 6, 5) IN (${ph(mds.length)}) AND crm_deleted_at IS NULL LIMIT ?`)
      .bind(...mds, MAX_MATCHES)
      .all<{ id: string; d: string | null }>();
    take(rows.results);
    return out;
  }
  if (isCustomFieldRef(cfg.source)) {
    const fieldId = cfg.source.slice(3);
    const rows = await db
      .prepare(
        `SELECT v.contact_id AS id, v.value AS d FROM contact_field_values v JOIN contacts c ON c.id = v.contact_id
         WHERE v.field_id = ? AND ${yearly ? "substr(v.value, 6, 5)" : "v.value"} IN (${ph(yearly ? mds.length : due.length)}) AND c.crm_deleted_at IS NULL LIMIT ?`,
      )
      .bind(fieldId, ...(yearly ? mds : due), MAX_MATCHES)
      .all<{ id: string; d: string | null }>();
    take(rows.results);
  }
  return out;
}

/** Bezeichnung des Datums (eigene Felder mit Namen). */
async function sourceLabel(db: D1Database, cfg: DateTriggerConfig): Promise<string> {
  if (!isCustomFieldRef(cfg.source)) return DATE_SOURCE_LABEL[cfg.source];
  const f = (await loadCustomFields(db)).get(cfg.source.slice(3));
  return f ? `„${f.label}“` : "eigenem Datumsfeld";
}

export async function runDateTriggerTick(env: Env, now = new Date()): Promise<number> {
  const db = env.DB;
  const { date: today, hour } = berlinParts(now);
  if (hour < ANNIVERSARY_HOUR) return 0;
  const autos = await db
    .prepare(
      `SELECT id, trigger_config FROM automations WHERE status = 'active' AND trigger_type = 'date.reached'
         AND (trigger_checked_at IS NULL OR trigger_checked_at < ?) LIMIT ?`,
    )
    .bind(today, AUTOMATIONS_PER_TICK)
    .all<{ id: string; trigger_config: string }>();
  const iso = now.toISOString();
  let created = 0;
  for (const a of autos.results) {
    const cfg = normalizeTriggerConfig("date.reached", safeJson(a.trigger_config));
    let matches = cfg.date ? await findDateMatches(db, cfg.date, today) : [];
    if (cfg.years?.length) matches = matches.filter((m) => m.years !== null && cfg.years!.includes(m.years));
    if (cfg.segmentId && matches.length) {
      const keep = await keepInSegment(db, [...new Set(matches.map((m) => m.id))], cfg.segmentId);
      matches = matches.filter((m) => keep.has(m.id));
    }
    const label = cfg.date ? describeDateTrigger(cfg.date, await sourceLabel(db, cfg.date)) : "";
    const stmts = matches.map((m) =>
      insertEventStmt(db, { type: "date.reached", contactId: m.id, data: { automationId: a.id, date: m.date, occurrence: m.occurrence, years: m.years, label }, occurredAt: iso }),
    );
    stmts.push(db.prepare(`UPDATE automations SET trigger_checked_at = ? WHERE id = ?`).bind(today, a.id));
    await runBatches(db, stmts);
    created += matches.length;
  }
  return created;
}

// ---------------------------------------------------------------------------
// Kommt neu in Zielgruppe
// ---------------------------------------------------------------------------

export async function segmentMemberIds(db: D1Database, segmentId: string): Promise<string[]> {
  const f = await segmentFilter(db, segmentId);
  const rows = await db.prepare(`SELECT c.id FROM contacts c WHERE c.crm_deleted_at IS NULL AND (${f.sql})`).bind(...f.params).all<{ id: string }>();
  return rows.results.map((r) => r.id);
}

export async function runSegmentTriggerTick(env: Env, now = new Date()): Promise<number> {
  const db = env.DB;
  const iso = now.toISOString();
  const autos = await db
    .prepare(
      `SELECT id, trigger_config, trigger_checked_at FROM automations WHERE status = 'active' AND trigger_type = 'segment.entered'
         AND (trigger_checked_at IS NULL OR trigger_checked_at < ?) ORDER BY trigger_checked_at LIMIT ?`,
    )
    .bind(new Date(now.getTime() - SEGMENT_CHECK_MS).toISOString(), AUTOMATIONS_PER_TICK)
    .all<{ id: string; trigger_config: string; trigger_checked_at: string | null }>();
  let created = 0;
  for (const a of autos.results) {
    const cfg = normalizeTriggerConfig("segment.entered", safeJson(a.trigger_config));
    const stmts: D1PreparedStatement[] = [];
    if (cfg.segmentId) {
      const members = new Set(await segmentMemberIds(db, cfg.segmentId));
      const prev = new Set(
        (await db.prepare(`SELECT contact_id FROM automation_segment_members WHERE automation_id = ?`).bind(a.id).all<{ contact_id: string }>()).results.map((r) => r.contact_id),
      );
      // Erste Prüfung: alle Mitglieder als Ausgangsstand; starten nur mit „bestehende sofort“.
      const first = a.trigger_checked_at === null;
      for (const id of members) {
        if (prev.has(id)) continue;
        stmts.push(db.prepare(`INSERT OR IGNORE INTO automation_segment_members (automation_id, contact_id, entered_at) VALUES (?, ?, ?)`).bind(a.id, id, iso));
        if (!first || cfg.startExisting) {
          stmts.push(insertEventStmt(db, { type: "segment.entered", contactId: id, data: { automationId: a.id, segmentId: cfg.segmentId, initial: first }, occurredAt: iso }));
          created++;
        }
      }
      // Wer herausfällt, zählt beim nächsten Eintritt wieder als „neu“.
      for (const id of prev) if (!members.has(id)) stmts.push(db.prepare(`DELETE FROM automation_segment_members WHERE automation_id = ? AND contact_id = ?`).bind(a.id, id));
    }
    stmts.push(db.prepare(`UPDATE automations SET trigger_checked_at = ? WHERE id = ?`).bind(iso, a.id));
    await runBatches(db, stmts);
  }
  return created;
}

/** Nach Änderung des Auslösers: Ausgangsstand verwerfen (nächste Prüfung beginnt neu). */
export function resetTriggerStateStmts(db: D1Database, automationId: string): D1PreparedStatement[] {
  return [
    db.prepare(`UPDATE automations SET trigger_checked_at = NULL WHERE id = ?`).bind(automationId),
    db.prepare(`DELETE FROM automation_segment_members WHERE automation_id = ?`).bind(automationId),
  ];
}

// ---------------------------------------------------------------------------
// Website-Besuch
// ---------------------------------------------------------------------------

export const pageMatches = (path: string, pages: string[] | undefined) => !pages?.length || pages.some((p) => path.toLowerCase().includes(p));

export async function intakeWebVisits(env: Env, now = new Date()): Promise<number> {
  const db = env.DB;
  const iso = now.toISOString();
  const autos = (await db.prepare(`SELECT * FROM automations WHERE status = 'active' AND trigger_type = 'web.visit'`).all<AutomationRow>()).results;
  const cur = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(WEB_CURSOR_KEY).first<{ value: string }>();
  const setCursor = (v: string) =>
    db
      .prepare(`INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, 'system') ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
      .bind(WEB_CURSOR_KEY, v, iso)
      .run();
  if (!autos.length) {
    // Keine Automation: nichts nachholen, Lesemarke auf jetzt.
    if (!cur || cur.value.split("|")[0]! < new Date(now.getTime() - 3600_000).toISOString()) await setCursor(`${iso}|`);
    return 0;
  }
  const [at, id] = (cur?.value ?? `${iso}|`).split("|") as [string, string | undefined];
  const visits = await db
    .prepare(
      `SELECT id, contact_id, host, path, created_at FROM web_visits INDEXED BY idx_web_visits_created
       WHERE created_at > ? OR (created_at = ? AND id > ?) ORDER BY created_at, id LIMIT ?`,
    )
    .bind(at, at, id ?? "", WEB_BATCH)
    .all<{ id: string; contact_id: string; host: string; path: string; created_at: string }>();
  let started = 0;
  for (const v of visits.results) {
    for (const a of autos) {
      if (!a.activated_at || v.created_at < a.activated_at) continue;
      const cfg = normalizeTriggerConfig("web.visit", safeJson(a.trigger_config));
      if (!pageMatches(v.path, cfg.pages)) continue;
      const days = cfg.withinDays ?? 14;
      let count = 1;
      if ((cfg.minVisits ?? 1) > 1) {
        const since = new Date(Date.parse(v.created_at) - days * 86_400_000).toISOString();
        const rows = await db
          .prepare(`SELECT path FROM web_visits WHERE contact_id = ? AND created_at >= ? AND created_at <= ? LIMIT 2000`)
          .bind(v.contact_id, since, v.created_at)
          .all<{ path: string }>();
        count = rows.results.filter((r) => pageMatches(r.path, cfg.pages)).length;
        if (count < cfg.minVisits!) continue;
      }
      const definition = normalizeDefinition(safeJson(a.definition));
      if (!definition.steps.length) continue;
      // Mehrfach: höchstens einmal je Zeitfenster.
      const bucket = Math.floor(Date.parse(v.created_at) / 86_400_000 / days);
      const run = await startRun(db, a, definition, v.contact_id, {
        eventId: `web:${v.id}`,
        context: { trigger: "web.visit", host: v.host, path: v.path, visits: count, withinDays: days },
        allowReentry: false,
        dedupe: cfg.allowReentry ? { key: "occasion", value: `web:${bucket}`, perContact: true } : undefined,
        now,
      });
      if (run) started++;
    }
  }
  const last = visits.results[visits.results.length - 1];
  if (last) await setCursor(`${last.created_at}|${last.id}`);
  else if (!cur) await setCursor(`${iso}|`);
  return started;
}

// ---------------------------------------------------------------------------
// Vorschau für die Oberfläche
// ---------------------------------------------------------------------------

export interface TriggerPreview {
  /** Kontakte, auf die der Auslöser grundsätzlich passt (Datum vorhanden bzw. in der Zielgruppe). */
  total: number;
  subscribers: number;
  customers: number;
  /** Stichtag: Anzahl je Monat (JJJJ-MM) in den nächsten 12 Monaten. */
  months?: { month: string; count: number }[];
  /** Stichtag einmalig: Datum schon vorbei (lösen nie mehr aus). */
  past?: number;
  /** Stichtag: nächste Termine (max. 5, ohne Namen). */
  next?: { day: string; count: number }[];
}

interface PreviewRow {
  id: string;
  d: string | null;
  status: string;
  marketing_basis: string | null;
}

export async function triggerPreview(db: D1Database, type: string, cfg: TriggerConfig, now = new Date()): Promise<TriggerPreview | null> {
  const seg = cfg.segmentId ? await segmentFilter(db, cfg.segmentId) : null;
  const segSql = seg ? ` AND (${seg.sql})` : "";
  const segParams = seg?.params ?? [];
  const tally = (rows: { status: string; marketing_basis: string | null }[]) => ({
    total: rows.length,
    subscribers: rows.filter((r) => r.status === "subscribed").length,
    customers: rows.filter((r) => r.status !== "subscribed" && r.marketing_basis === "existing_customer" && (r.status === "none" || r.status === "pending")).length,
  });
  if (type === "segment.entered") {
    if (!seg) return null;
    const rows = await db
      .prepare(`SELECT c.id, c.status, c.marketing_basis FROM contacts c WHERE c.crm_deleted_at IS NULL${segSql}`)
      .bind(...segParams)
      .all<PreviewRow>();
    return tally(rows.results);
  }
  if (type !== "date.reached" || !cfg.date) return null;
  const date = cfg.date;
  let rows: PreviewRow[];
  if (isCustomFieldRef(date.source)) {
    rows = (
      await db
        .prepare(
          `SELECT c.id, v.value AS d, c.status, c.marketing_basis FROM contact_field_values v JOIN contacts c ON c.id = v.contact_id
           WHERE v.field_id = ? AND c.crm_deleted_at IS NULL${segSql}`,
        )
        .bind(date.source.slice(3), ...segParams)
        .all<PreviewRow>()
    ).results;
  } else {
    const col = date.source === "birth_date" ? "birth_date" : "plant_commissioned";
    rows = (
      await db
        .prepare(`SELECT c.id, c.${col} AS d, c.status, c.marketing_basis FROM contacts c WHERE c.${col} IS NOT NULL AND c.crm_deleted_at IS NULL${segSql}`)
        .bind(...segParams)
        .all<PreviewRow>()
    ).results;
  }
  const today = berlinParts(now).date;
  const until = `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`;
  const months = new Map<string, number>();
  const days = new Map<string, number>();
  let past = 0;
  const valid: PreviewRow[] = [];
  for (const r of rows) {
    let d = r.d?.slice(0, 10) ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    if (date.source === "eeg_end") d = eegEndDate(d) ?? "";
    if (!d) continue;
    valid.push(r);
    const next = nextTriggerDay(d, date, today);
    if (next && cfg.years?.length && (next.years === null || !cfg.years.includes(next.years))) continue;
    if (!next) {
      past++;
      continue;
    }
    if (next.day >= until) continue;
    months.set(next.day.slice(0, 7), (months.get(next.day.slice(0, 7)) ?? 0) + 1);
    days.set(next.day, (days.get(next.day) ?? 0) + 1);
  }
  const monthList: { month: string; count: number }[] = [];
  for (let i = 0; i < 12; i++) {
    const y = Number(today.slice(0, 4));
    const m = Number(today.slice(5, 7)) - 1 + i;
    const key = `${y + Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, "0")}`;
    monthList.push({ month: key, count: months.get(key) ?? 0 });
  }
  return {
    ...tally(valid),
    months: monthList,
    past: date.repeat === "once" ? past : undefined,
    next: [...days.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(0, 5).map(([day, count]) => ({ day, count })),
  };
}
