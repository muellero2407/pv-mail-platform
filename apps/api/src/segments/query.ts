/**
 * Zielgruppen → SQL. Alle Werte werden als Parameter gebunden (keine Werte im SQL-Text).
 * Grundbedingungen gelten IMMER: Status subscribed, E-Mail vorhanden, nicht auf der Sperrliste (E-Mail).
 */
import type { SegmentDefinition, SegmentRule } from "@pv/shared";

/** D1 erlaubt höchstens 100 gebundene Parameter je Anweisung. */
const MAX_PARAMS = 95;

export class SegmentTooComplexError extends Error {
  constructor() {
    super("segment_too_complex");
  }
}

export const RECIPIENT_BASE = `c.status = 'subscribed' AND c.email IS NOT NULL AND c.email <> ''
  AND NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.channel = 'email' AND s.address = c.email)`;

/**
 * Wie RECIPIENT_BASE, zusätzlich gekennzeichnete Bestandskunden (§ 7 Abs. 3 UWG) ohne Abmeldung/Bounce/Beschwerde.
 * Nur für Newsletter, bei denen „auch an Bestandskunden“ eingeschaltet ist.
 */
export const RECIPIENT_BASE_WITH_CUSTOMERS = `(c.status = 'subscribed' OR (c.marketing_basis = 'existing_customer' AND c.status IN ('none', 'pending')))
  AND c.email IS NOT NULL AND c.email <> ''
  AND NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.channel = 'email' AND s.address = c.email)`;

export interface RecipientOptions {
  /** Auch gekennzeichnete Bestandskunden (campaigns.include_customers). */
  customers?: boolean;
}

const placeholders = (n: number) => Array.from({ length: n }, () => "?").join(", ");
const DEAL = `SELECT 1 FROM crm_deals d WHERE d.contact_id = c.id AND d.crm_deleted_at IS NULL`;

/** SQL einer einzelnen Regel (für `FROM contacts c`), auch für Bedingungen in Automationen. */
export function segmentRuleSql(r: SegmentRule): { sql: string; params: unknown[] } {
  const v = r.values;
  const neg = r.op === "none" || r.op === "no";
  const wrap = (exists: string) => (neg ? `NOT EXISTS (${exists})` : `EXISTS (${exists})`);
  switch (r.field) {
    case "contact_type":
      return {
        sql: `coalesce(json_extract(c.attributes, '$.crm.contactType'), '') ${neg ? "NOT IN" : "IN"} (${placeholders(v.length)})`,
        params: v,
      };
    case "crm_tag":
      return { sql: wrap(`SELECT 1 FROM json_each(c.attributes, '$.crm.tags') t WHERE t.value IN (${placeholders(v.length)})`), params: v };
    case "tag":
      return { sql: wrap(`SELECT 1 FROM contact_tags ct WHERE ct.contact_id = c.id AND ct.tag_id IN (${placeholders(v.length)})`), params: v };
    case "deal_status":
      return { sql: wrap(`${DEAL} AND d.status_id IN (${placeholders(v.length)})`), params: v };
    case "project_type":
      return { sql: wrap(`${DEAL} AND d.project_type_id IN (${placeholders(v.length)})`), params: v };
    case "has_deal":
      return { sql: wrap(DEAL), params: [] };
    case "postal_code": {
      const any = v.map(() => `substr(coalesce(c.postal_code, ''), 1, length(?)) = ?`).join(" OR ");
      return { sql: neg ? `NOT (${any})` : `(${any})`, params: v.flatMap((x) => [x, x]) };
    }
    case "city":
      return {
        sql: `lower(trim(coalesce(c.city, ''))) ${neg ? "NOT IN" : "IN"} (${placeholders(v.length)})`,
        params: v.map((x) => x.toLowerCase()),
      };
    case "source":
      return { sql: `coalesce(c.source, '') ${neg ? "NOT IN" : "IN"} (${placeholders(v.length)})`, params: v };
    case "lead_source":
      return {
        sql: wrap(`SELECT 1 FROM leads l WHERE l.contact_id = c.id AND l.is_test = 0 AND l.source IN (${placeholders(v.length)})`),
        params: v,
      };
    case "in_crm":
      return { sql: neg ? `c.photovate_id IS NULL` : `c.photovate_id IS NOT NULL`, params: [] };
    case "lifecycle_stage":
      return { sql: `coalesce(c.lifecycle_stage, 'contact') ${neg ? "NOT IN" : "IN"} (${placeholders(v.length)})`, params: v };
    case "first_channel":
      return { sql: `coalesce(c.first_channel, 'other') ${neg ? "NOT IN" : "IN"} (${placeholders(v.length)})`, params: v };
    case "email_type":
      return { sql: `coalesce(c.email_type, '') ${neg ? "NOT IN" : "IN"} (${placeholders(v.length)})`, params: v };
    case "phone_type":
      return { sql: `coalesce(c.phone_type, '') ${neg ? "NOT IN" : "IN"} (${placeholders(v.length)})`, params: v };
    case "active_within": {
      // „eins von“ = innerhalb des längsten gewählten Zeitraums.
      const days = Math.max(...v.map(Number).filter((n) => n > 0), 0);
      const within = `coalesce(c.last_activity_at, '') >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)`;
      return { sql: neg ? `NOT (${within})` : within, params: [`-${days} days`] };
    }
    case "distance": {
      // „eins von“ = innerhalb des größten gewählten Umkreises; ohne bekannte PLZ nie „im Umkreis“.
      const km = Math.max(...v.map(Number).filter((n) => n > 0), 0);
      const within = `(c.distance_km IS NOT NULL AND c.distance_km <= ?)`;
      return { sql: neg ? `NOT ${within}` : within, params: [km] };
    }
    case "drive_time": {
      const min = Math.max(...v.map(Number).filter((n) => n > 0), 0);
      const within = `(c.drive_min IS NOT NULL AND c.drive_min <= ?)`;
      return { sql: neg ? `NOT ${within}` : within, params: [min] };
    }
    case "district":
      return { sql: `coalesce(c.geo_district_code, '') ${neg ? "NOT IN" : "IN"} (${placeholders(v.length)})`, params: v };
    case "has_plant":
      return { sql: neg ? `c.plant_kwp IS NULL` : `c.plant_kwp IS NOT NULL`, params: [] };
    case "plant_storage":
      return { sql: neg ? `coalesce(c.plant_has_storage, 0) = 0` : `c.plant_has_storage = 1`, params: [] };
    case "eeg_end": {
      // Endjahr = Inbetriebnahmejahr + 20; „ended“ = vor dem laufenden Jahr.
      const end = `(CAST(substr(c.plant_commissioned, 1, 4) AS INTEGER) + 20 - CAST(strftime('%Y', 'now') AS INTEGER))`;
      const parts = v.map((x) => (x === "ended" ? `${end} < 0` : `${end} = ?`));
      const params = v.filter((x) => x !== "ended").map(Number);
      const any = `(c.plant_commissioned IS NOT NULL AND (${parts.join(" OR ")}))`;
      return { sql: neg ? `NOT ${any}` : any, params };
    }
    case "market_storage_rate": {
      const pct = Math.max(...v.map(Number).filter((n) => n > 0), 0);
      const below = `EXISTS (SELECT 1 FROM mastr_postal_stats m WHERE m.plz = c.postal_code AND m.pv_units >= 10 AND m.pv_with_storage * 100.0 / m.pv_units < ?)`;
      return { sql: neg ? `NOT ${below}` : below, params: [pct] };
    }
    case "market_eeg": {
      const n = Math.min(...v.map(Number).filter((x) => x > 0));
      const many = `EXISTS (SELECT 1 FROM mastr_postal_stats m WHERE m.plz = c.postal_code AND m.pv_eeg_ended + m.pv_eeg_ending >= ?)`;
      return { sql: neg ? `NOT ${many}` : many, params: [Number.isFinite(n) ? n : 0] };
    }
    case "grid_operator":
      return { sql: `coalesce(c.grid_operator_id, '') ${neg ? "NOT IN" : "IN"} (${placeholders(v.length)})`, params: v };
    case "score_level":
      return { sql: `coalesce(c.score_level, 'cold') ${neg ? "NOT IN" : "IN"} (${placeholders(v.length)})`, params: v };
  }
}

/** WHERE-Bedingung (für `FROM contacts c`) samt Parametern. */
export function segmentWhere(def: SegmentDefinition | null, opts: RecipientOptions = {}): { sql: string; params: unknown[] } {
  const base = opts.customers ? RECIPIENT_BASE_WITH_CUSTOMERS : RECIPIENT_BASE;
  const parts = (def?.rules ?? []).map(segmentRuleSql);
  const params = parts.flatMap((p) => p.params);
  if (params.length > MAX_PARAMS) throw new SegmentTooComplexError();
  if (!parts.length) return { sql: base, params: [] };
  const joined = parts.map((p) => `(${p.sql})`).join(def!.match === "any" ? " OR " : " AND ");
  return { sql: `${base} AND (${joined})`, params };
}

/** Nur die Regeln (ohne Empfänger-Grundbedingung) – für Bedingungen an Newsletter-Bausteinen. */
export function conditionWhere(def: SegmentDefinition): { sql: string; params: unknown[] } {
  const parts = def.rules.map(segmentRuleSql);
  const params = parts.flatMap((p) => p.params);
  if (params.length > MAX_PARAMS) throw new SegmentTooComplexError();
  if (!parts.length) return { sql: "1", params: [] };
  return { sql: parts.map((p) => `(${p.sql})`).join(def.match === "any" ? " OR " : " AND "), params };
}

export async function countRecipients(db: D1Database, def: SegmentDefinition | null, opts: RecipientOptions = {}): Promise<number> {
  const w = segmentWhere(def, opts);
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM contacts c WHERE ${w.sql}`).bind(...w.params).first<{ n: number }>();
  return row?.n ?? 0;
}

export interface RecipientSample {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  postal_code: string | null;
  city: string | null;
}

export async function sampleRecipients(db: D1Database, def: SegmentDefinition | null, limit = 10): Promise<RecipientSample[]> {
  const w = segmentWhere(def);
  const rows = await db
    .prepare(
      `SELECT c.id, c.email, c.first_name, c.last_name, c.company, c.postal_code, c.city FROM contacts c
       WHERE ${w.sql} ORDER BY c.last_name COLLATE NOCASE, c.first_name COLLATE NOCASE, c.email LIMIT ?`,
    )
    .bind(...w.params, Math.max(1, Math.min(50, limit)))
    .all<RecipientSample>();
  return rows.results;
}
