/**
 * Eigene Felder: Laden der Definitionen und Schreiben der Werte je Kontakt.
 * Typen/Prüfung in packages/shared/src/custom-fields.ts.
 */
import { customFieldFromRow, formatFieldValue, normalizeFieldValue, type CustomField } from "@pv/shared";
import { insertEventStmt } from "../lib/events.js";

export type CustomFieldMap = Map<string, CustomField>;

export async function loadCustomFields(db: D1Database): Promise<CustomFieldMap> {
  const rows = await db
    .prepare(`SELECT id, key, label, type, config, sort FROM custom_fields ORDER BY sort, label COLLATE NOCASE`)
    .all<{ id: string; key: string; label: string; type: string; config: string; sort: number }>();
  return new Map(rows.results.map((r) => [r.id, customFieldFromRow(r)]));
}

export interface FieldWrite {
  fieldId: string;
  value: string | null;
  num: number | null;
}

/**
 * Prüft Rohwerte {feldId: wert|null} gegen die Felder. Berechnete und unbekannte Felder → Fehler je Feld.
 */
export function prepareFieldWrites(
  fields: CustomFieldMap,
  raw: Record<string, unknown>,
): { writes: FieldWrite[]; errors: { fieldId: string; error: string }[] } {
  const writes: FieldWrite[] = [];
  const errors: { fieldId: string; error: string }[] = [];
  for (const [fieldId, v] of Object.entries(raw)) {
    const f = fields.get(fieldId);
    if (!f) {
      errors.push({ fieldId, error: "field_unknown" });
      continue;
    }
    const n = normalizeFieldValue(f, v);
    if (!n.ok) errors.push({ fieldId, error: n.error });
    else writes.push({ fieldId, value: n.value, num: n.num });
  }
  return { writes, errors };
}

/** Wert eines Automationsschritts: bei Datum steht "today" für den Tag des Durchlaufs (deutsche Zeit). */
export function stepFieldValue(f: CustomField | undefined, value: string | null, now: Date): string | null {
  if (f?.type === "date" && value === "today") return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(now);
  return value;
}

/** Anweisungen zum Speichern (Wert null = löschen). */
export function fieldWriteStmts(db: D1Database, contactId: string, writes: FieldWrite[], by: string | null, now: string): D1PreparedStatement[] {
  return writes.map((w) =>
    w.value === null
      ? db.prepare(`DELETE FROM contact_field_values WHERE contact_id = ? AND field_id = ?`).bind(contactId, w.fieldId)
      : db
          .prepare(
            `INSERT INTO contact_field_values (contact_id, field_id, value, num, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (contact_id, field_id) DO UPDATE SET value = excluded.value, num = excluded.num, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
          )
          .bind(contactId, w.fieldId, w.value, w.num, now, by),
  );
}

/** Speichert Werte eines Kontakts samt Ereignis (ohne Werte, nur Feld-IDs). */
export async function setContactFields(db: D1Database, contactId: string, writes: FieldWrite[], by: string | null, source: string, now: string): Promise<void> {
  if (!writes.length) return;
  await db.batch([
    ...fieldWriteStmts(db, contactId, writes, by, now),
    insertEventStmt(db, { type: "contact.fields_set", contactId, data: { fields: writes.map((w) => w.fieldId), by, source }, occurredAt: now }),
  ]);
}

/** Gespeicherte Werte eines Kontakts {feldId: wert}. */
export async function contactFieldValues(db: D1Database, contactId: string): Promise<Record<string, string>> {
  const rows = await db.prepare(`SELECT field_id, value FROM contact_field_values WHERE contact_id = ?`).bind(contactId).all<{ field_id: string; value: string }>();
  return Object.fromEntries(rows.results.map((r) => [r.field_id, r.value]));
}

/**
 * Platzhalter-Werte eigener (gepflegter) Felder je Kontakt, formatiert: {key: "ja"|"15.03.2026"|…}.
 * Jedes Feld steht drin (leer = ""), damit {{key|Ersatz}} den Ersatztext zeigt statt stehen zu bleiben.
 */
export async function placeholderValues(db: D1Database, contactIds: string[], fields?: CustomFieldMap): Promise<Map<string, Record<string, string>>> {
  const map = fields ?? (await loadCustomFields(db));
  const kept = [...map.values()].filter((f) => f.type !== "calc");
  const out = new Map<string, Record<string, string>>();
  if (!kept.length) return out;
  const empty = Object.fromEntries(kept.map((f) => [f.key, ""]));
  for (const id of contactIds) out.set(id, { ...empty });
  const ids = [...new Set(contactIds.filter(Boolean))].slice(0, 90);
  if (!ids.length) return out;
  const rows = await db
    .prepare(`SELECT contact_id, field_id, value FROM contact_field_values WHERE contact_id IN (${ids.map(() => "?").join(", ")})`)
    .bind(...ids)
    .all<{ contact_id: string; field_id: string; value: string }>();
  for (const r of rows.results) {
    const f = map.get(r.field_id);
    const rec = out.get(r.contact_id);
    if (f && rec && f.type !== "calc") rec[f.key] = formatFieldValue(f, r.value);
  }
  return out;
}

/** Leere Platzhalter-Werte (Testmail an fremde Adresse, Beispielperson). */
export async function emptyPlaceholderValues(db: D1Database): Promise<Record<string, string>> {
  const map = await loadCustomFields(db);
  return Object.fromEntries([...map.values()].filter((f) => f.type !== "calc").map((f) => [f.key, ""]));
}
