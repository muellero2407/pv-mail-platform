/**
 * Zielgruppen → SQL. Alle Werte werden als Parameter gebunden (keine Werte im SQL-Text).
 * Grundbedingungen gelten IMMER: Status subscribed, E-Mail vorhanden, nicht auf der Sperrliste (E-Mail).
 */
import {
  customFieldId,
  customFieldRefs,
  isCustomFieldRef,
  normalizeSegment,
  segmentRefs,
  SEGMENT_LIMITS,
  type CustomField,
  type SegmentDefinition,
  type SegmentField,
  type SegmentRule,
  FREQUENCY_MIN_DAYS,
} from "@pv/shared";
import { loadCustomFields, type CustomFieldMap } from "../custom-fields/store.js";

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

/** Gespeicherte Zielgruppen, auf die eine Definition verweist („ist in Zielgruppe“), nach ID. */
export type SegmentRefs = Map<string, SegmentDefinition>;

/** Was die SQL-Erzeugung außer der Definition braucht (vorher geladen, weil sie selbst nicht abfragt). */
export interface SegmentContext {
  /** Aufgelöste Verweise auf andere Zielgruppen (siehe loadSegmentRefs). */
  refs?: SegmentRefs;
  /** Eigene Felder (für berechnete Felder; gepflegte funktionieren auch ohne). */
  fields?: CustomFieldMap;
}

export interface RecipientOptions extends SegmentContext {
  /** Auch gekennzeichnete Bestandskunden (campaigns.include_customers). */
  customers?: boolean;
  /** Newsletter-Einstellungen der Empfänger beachten (Themenwahl, Häufigkeit, Pause) – nur für Newsletter. */
  newsletter?: NewsletterPreferenceOptions;
}

export interface NewsletterPreferenceOptions {
  /** Dieser Newsletter (zählt bei der Häufigkeit nicht mit). */
  campaignId: string;
  /** Thema des Newsletters oder null (allgemein). */
  topicId: string | null;
  /** Bezugszeit (ISO), Standard jetzt. */
  now?: string;
}

/** Bedingung für die Newsletter-Einstellungen der Empfänger (für `FROM contacts c`). */
export function preferenceSql(o: NewsletterPreferenceOptions): { sql: string; params: unknown[] } {
  const now = o.now ? new Date(o.now) : new Date();
  const before = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
  const parts = [
    `(c.newsletter_paused_until IS NULL OR c.newsletter_paused_until <= ?)`,
    `(c.newsletter_frequency IS NULL OR NOT EXISTS (SELECT 1 FROM messages pm WHERE pm.contact_id = c.id AND pm.kind = 'campaign'
       AND pm.created_at > (CASE c.newsletter_frequency WHEN 'monthly' THEN ? ELSE ? END)
       AND pm.status NOT IN ('suppressed', 'failed') AND pm.campaign_id IS NOT ?))`,
  ];
  const params: unknown[] = [now.toISOString(), before(FREQUENCY_MIN_DAYS.monthly), before(FREQUENCY_MIN_DAYS.quarterly), o.campaignId];
  if (o.topicId) {
    parts.push(`NOT EXISTS (SELECT 1 FROM contact_topic_optouts o WHERE o.contact_id = c.id AND o.topic_id = ?)`);
    params.push(o.topicId);
  }
  return { sql: parts.join(" AND "), params };
}

/** Ausdrücke der Zahlenfelder (NULL = unbekannt/leer). */
export const NUMBER_EXPR: Partial<Record<SegmentField, string>> = {
  distance_km: "c.distance_km",
  drive_min: "c.drive_min",
  plant_kwp: "c.plant_kwp",
  plant_storage_kwh: "c.plant_storage_kwh",
  plant_year: "CAST(substr(c.plant_commissioned, 1, 4) AS INTEGER)",
  eeg_end_year: "(CAST(substr(c.plant_commissioned, 1, 4) AS INTEGER) + 20)",
  score: "c.score",
};

function numberRuleSql(expr: string, r: SegmentRule): { sql: string; params: unknown[] } {
  switch (r.op) {
    case "empty":
      return { sql: `${expr} IS NULL`, params: [] };
    case "set":
      return { sql: `${expr} IS NOT NULL`, params: [] };
    case "lt":
      return { sql: `${expr} < ?`, params: [Number(r.values[0])] };
    case "gt":
      return { sql: `${expr} > ?`, params: [Number(r.values[0])] };
    default:
      return { sql: `${expr} BETWEEN ? AND ?`, params: [Number(r.values[0]), Number(r.values[1])] };
  }
}

/**
 * Lädt die Zielgruppen, auf die `def` verweist (auch über mehrere Stufen, höchstens SEGMENT_LIMITS.refDepth).
 * Nicht gefundene Verweise fehlen in der Map → die Regel trifft auf niemanden zu („ist nicht in“: auf alle).
 */
export async function loadSegmentRefs(db: D1Database, def: SegmentDefinition | null): Promise<SegmentRefs> {
  const refs: SegmentRefs = new Map();
  let todo = def ? segmentRefs(def) : [];
  for (let depth = 0; depth < SEGMENT_LIMITS.refDepth && todo.length; depth++) {
    const ids = todo.filter((id) => !refs.has(id));
    if (!ids.length) break;
    const rows = await db
      .prepare(`SELECT id, definition FROM segments WHERE id IN (${placeholders(ids.length)})`)
      .bind(...ids)
      .all<{ id: string; definition: string }>();
    todo = [];
    for (const r of rows.results) {
      let d: SegmentDefinition;
      try {
        d = normalizeSegment(JSON.parse(r.definition));
      } catch {
        continue;
      }
      refs.set(r.id, d);
      todo.push(...segmentRefs(d));
    }
  }
  return refs;
}

/** Lädt Verweise und – falls verwendet – eigene Felder (auch die der verwiesenen Zielgruppen). */
export async function loadSegmentContext(db: D1Database, def: SegmentDefinition | null): Promise<SegmentContext> {
  if (!def) return {};
  const refs = segmentRefs(def).length ? await loadSegmentRefs(db, def) : undefined;
  const usesFields = customFieldRefs(def).length > 0 || [...(refs?.values() ?? [])].some((d) => customFieldRefs(d).length > 0);
  return { refs, fields: usesFields ? await loadCustomFields(db) : undefined };
}

const placeholders = (n: number) => Array.from({ length: n }, () => "?").join(", ");
const DEAL = `SELECT 1 FROM crm_deals d WHERE d.contact_id = c.id AND d.crm_deleted_at IS NULL`;

/** SQL einer einzelnen Regel (für `FROM contacts c`), auch für Bedingungen in Automationen. */
export function segmentRuleSql(r: SegmentRule, ctx: SegmentContext = {}, path: string[] = []): { sql: string; params: unknown[] } {
  const v = r.values;
  if (isCustomFieldRef(r.field)) return customRuleSql(r, customFieldId(r.field), ctx.fields);
  const refs = ctx.refs;
  const numExpr = NUMBER_EXPR[r.field];
  if (numExpr) return numberRuleSql(numExpr, r);
  if (r.field === "in_segment") {
    const id = v[0] ?? "";
    const ref = refs?.get(id);
    // Unbekannt, Kreis oder zu tief verschachtelt: „ist in“ trifft niemanden, „ist nicht in“ alle.
    if (!ref || path.includes(id) || path.length >= SEGMENT_LIMITS.refDepth) return { sql: r.op === "notin" ? "1" : "0", params: [] };
    const inner = definitionSql(ref, ctx, [...path, id]);
    // coalesce: unbekannte Werte (NULL) zählen als „nicht in der Zielgruppe“.
    return { sql: r.op === "notin" ? `NOT coalesce((${inner.sql}), 0)` : `coalesce((${inner.sql}), 0)`, params: inner.params };
  }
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
    case "nps_category":
      return { sql: `coalesce(c.nps_category, 'none') ${neg ? "NOT IN" : "IN"} (${placeholders(v.length)})`, params: v };
    case "energy_type":
      return { sql: `coalesce(c.energy_type, 'none') ${neg ? "NOT IN" : "IN"} (${placeholders(v.length)})`, params: v };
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
    default:
      // Zahlenfelder und Zielgruppen-Verweise werden oben behandelt.
      return { sql: "0", params: [] };
  }
}

const CFV = `SELECT 1 FROM contact_field_values v WHERE v.contact_id = c.id AND v.field_id = ?`;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Regel auf ein eigenes Feld. Gepflegte Felder brauchen keine Definition (Vergleich ergibt sich aus der Regel:
 * Datum-Werte → Text-Vergleich auf `value`, Zahlen → `num`). Berechnete Felder rechnen die Stufen aus der Quelle.
 * Unbekanntes Feld: trifft niemanden („ist keiner von“/„nein“/„ist leer“: alle).
 */
function customRuleSql(r: SegmentRule, fieldId: string, fields?: CustomFieldMap): { sql: string; params: unknown[] } {
  const v = r.values;
  const f = fields?.get(fieldId);
  if (fields && !f) return { sql: r.op === "none" || r.op === "no" || r.op === "empty" ? "1" : "0", params: [] };
  if (f?.type === "calc") return calcRuleSql(r, f, fields!);
  const ex = (cond: string, params: unknown[] = [], neg = false) => ({ sql: `${neg ? "NOT " : ""}EXISTS (${CFV}${cond})`, params: [fieldId, ...params] });
  switch (r.op) {
    case "any":
    case "none":
      return ex(` AND lower(v.value) IN (${placeholders(v.length)})`, v.map((x) => x.toLowerCase()), r.op === "none");
    case "yes":
      return ex(` AND v.value = '1'`);
    case "no":
      return ex(` AND v.value = '1'`, [], true);
    case "set":
      return ex(` AND v.value <> ''`);
    case "empty":
      return ex(` AND v.value <> ''`, [], true);
    case "within":
      return ex(` AND v.value >= date('now', ?) AND v.value <= date('now')`, [`-${Number(v[0])} days`]);
    case "next":
      return ex(` AND v.value >= date('now') AND v.value <= date('now', ?)`, [`+${Number(v[0])} days`]);
    case "older":
      return ex(` AND v.value < date('now', ?)`, [`-${Number(v[0])} days`]);
    case "lt":
    case "gt":
    case "between": {
      const isDate = DATE_RE.test(v[0] ?? "");
      const col = isDate ? "v.value" : "v.num";
      const vals = isDate ? v : v.map(Number);
      if (r.op === "between") return ex(` AND ${col} BETWEEN ? AND ?`, vals.slice(0, 2));
      return ex(` AND ${col} ${r.op === "lt" ? "<" : ">"} ?`, [vals[0]]);
    }
    default:
      return { sql: "0", params: [] };
  }
}

/** Berechnetes Feld: Stufe aus der Quelle; gewählte Stufen → Wertebereiche (keine Quelle = keine Stufe). */
function calcRuleSql(r: SegmentRule, f: CustomField, fields: CustomFieldMap): { sql: string; params: unknown[] } {
  const calc = f.calc;
  if (!calc) return { sql: r.op === "none" ? "1" : "0", params: [] };
  let expr: string;
  let exprParams: unknown[] = [];
  if (isCustomFieldRef(calc.source)) {
    const src = fields.get(customFieldId(calc.source));
    if (!src || src.type !== "number") return { sql: r.op === "none" ? "1" : "0", params: [] };
    expr = `(SELECT v.num FROM contact_field_values v WHERE v.contact_id = c.id AND v.field_id = ?)`;
    exprParams = [src.id];
  } else {
    const e = NUMBER_EXPR[calc.source as SegmentField];
    if (!e) return { sql: r.op === "none" ? "1" : "0", params: [] };
    expr = e;
  }
  const parts: { sql: string; params: unknown[] }[] = [];
  calc.bands.forEach((b, i) => {
    if (!r.values.some((x) => x.toLowerCase() === b.label.toLowerCase())) return;
    const lower = i > 0 ? calc.bands[i - 1]!.max : null;
    const conds: string[] = [];
    const params: unknown[] = [];
    if (lower !== null) conds.push(`${expr} > ?`), params.push(...exprParams, lower);
    if (b.max !== null) conds.push(`${expr} <= ?`), params.push(...exprParams, b.max);
    if (!conds.length) conds.push(`${expr} IS NOT NULL`), params.push(...exprParams);
    parts.push({ sql: conds.join(" AND "), params });
  });
  const any = parts.length ? parts.map((p) => `(${p.sql})`).join(" OR ") : "0";
  const params = parts.flatMap((p) => p.params);
  return { sql: r.op === "none" ? `NOT coalesce((${any}), 0)` : `coalesce((${any}), 0)`, params };
}

/** Bedingung einer Definition ohne Grundregel ("1" ohne Regeln). */
function definitionSql(def: SegmentDefinition, ctx: SegmentContext = {}, path: string[] = []): { sql: string; params: unknown[] } {
  const items = [
    ...def.rules.map((r) => segmentRuleSql(r, ctx, path)),
    ...(def.groups ?? []).map((g) => {
      const parts = g.rules.map((r) => segmentRuleSql(r, ctx, path));
      return { sql: parts.map((p) => `(${p.sql})`).join(g.match === "any" ? " OR " : " AND "), params: parts.flatMap((p) => p.params) };
    }),
  ];
  if (!items.length) return { sql: "1", params: [] };
  return { sql: items.map((p) => `(${p.sql})`).join(def.match === "any" ? " OR " : " AND "), params: items.flatMap((p) => p.params) };
}

/** Teilbedingungen in Anzeigereihenfolge: erst die Regeln, dann die Gruppen (für Zählung je Zeile). */
export function definitionItemsSql(def: SegmentDefinition, ctx: SegmentContext = {}): { sql: string; params: unknown[] }[] {
  return [
    ...def.rules.map((r) => segmentRuleSql(r, ctx)),
    ...(def.groups ?? []).map((g) => definitionSql({ version: 1, match: g.match, rules: g.rules }, ctx)),
  ];
}

export const recipientBase = (opts: RecipientOptions = {}) => (opts.customers ? RECIPIENT_BASE_WITH_CUSTOMERS : RECIPIENT_BASE);

/** WHERE-Bedingung (für `FROM contacts c`) samt Parametern. */
export function segmentWhere(def: SegmentDefinition | null, opts: RecipientOptions = {}): { sql: string; params: unknown[] } {
  const pref = opts.newsletter ? preferenceSql(opts.newsletter) : null;
  const baseSql = pref ? `${recipientBase(opts)} AND ${pref.sql}` : recipientBase(opts);
  const baseParams = pref?.params ?? [];
  if (!def) return { sql: baseSql, params: baseParams };
  const cond = definitionSql(def, opts);
  if (cond.params.length + baseParams.length > MAX_PARAMS) throw new SegmentTooComplexError();
  if (cond.sql === "1") return { sql: baseSql, params: baseParams };
  return { sql: `${baseSql} AND (${cond.sql})`, params: [...baseParams, ...cond.params] };
}

/** Nur die Regeln (ohne Empfänger-Grundbedingung) – für Bedingungen an Newsletter-Bausteinen. */
export function conditionWhere(def: SegmentDefinition, ctx: SegmentContext = {}): { sql: string; params: unknown[] } {
  const cond = definitionSql(def, ctx);
  if (cond.params.length > MAX_PARAMS) throw new SegmentTooComplexError();
  return cond;
}

/** Wie segmentWhere, lädt aber Verweise auf andere Zielgruppen selbst. */
export async function recipientsWhere(db: D1Database, def: SegmentDefinition | null, opts: RecipientOptions = {}): Promise<{ sql: string; params: unknown[] }> {
  const ctx = opts.refs || opts.fields ? {} : await loadSegmentContext(db, def);
  return segmentWhere(def, { ...ctx, ...opts });
}

export async function countRecipients(db: D1Database, def: SegmentDefinition | null, opts: RecipientOptions = {}): Promise<number> {
  const w = await recipientsWhere(db, def, opts);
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

export async function sampleRecipients(db: D1Database, def: SegmentDefinition | null, limit = 10, opts: RecipientOptions = {}): Promise<RecipientSample[]> {
  const w = await recipientsWhere(db, def, opts);
  const rows = await db
    .prepare(
      `SELECT c.id, c.email, c.first_name, c.last_name, c.company, c.postal_code, c.city FROM contacts c
       WHERE ${w.sql} ORDER BY c.last_name COLLATE NOCASE, c.first_name COLLATE NOCASE, c.email LIMIT ?`,
    )
    .bind(...w.params, Math.max(1, Math.min(50, limit)))
    .all<RecipientSample>();
  return rows.results;
}
