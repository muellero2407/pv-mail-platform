/**
 * Eigene Felder: vom Team angelegte Kontaktfelder.
 *
 * - Gepflegte Felder (Auswahl, Ja/Nein, Zahl, Datum, Text): Werte je Kontakt in `contact_field_values`,
 *   gesetzt im Kontaktfenster, per CSV-Import oder über den Automationsschritt „Feld setzen“.
 * - Berechnete Felder (`calc`): Stufen aus einer Zahl (z. B. Anlagenklasse aus kWp) – werden beim Abfragen
 *   berechnet, nichts wird gespeichert.
 *
 * In Zielgruppen/Bedingungen heißt das Feld `cf:<ID>`; als Platzhalter `{{<key>}}`.
 */
import { PLACEHOLDER_KEYS } from "./placeholders.js";
import type { SegmentFieldMeta } from "./segments.js";

export type CustomFieldType = "select" | "boolean" | "number" | "date" | "text" | "calc";

export const CUSTOM_FIELD_TYPES: { id: CustomFieldType; label: string; hint: string }[] = [
  { id: "select", label: "Auswahl", hint: "feste Liste, z. B. Dachart: Ziegel, Blech, Flachdach" },
  { id: "boolean", label: "Ja/Nein", hint: "z. B. Wartungsvertrag" },
  { id: "number", label: "Zahl", hint: "z. B. Stromverbrauch in kWh" },
  { id: "date", label: "Datum", hint: "z. B. letzte Wartung" },
  { id: "text", label: "Text", hint: "kurzer freier Text, z. B. Wechselrichter-Modell" },
  { id: "calc", label: "Berechnet (Stufen)", hint: "Stufen aus einer Zahl, z. B. Anlagenklasse aus der Anlagenleistung" },
];

export interface CalcBand {
  label: string;
  /** Obergrenze (einschließlich); null = alles darüber (nur bei der letzten Stufe). */
  max: number | null;
}

export interface CustomFieldCalc {
  /** Zahlenfeld der Zielgruppen (z. B. plant_kwp) oder eigenes Zahlenfeld `cf:<ID>`. */
  source: string;
  bands: CalcBand[];
}

export interface CustomField {
  id: string;
  /** Name für Platzhalter ({{key}}), fest ab Anlage. */
  key: string;
  label: string;
  type: CustomFieldType;
  /** Auswahlwerte (nur select). */
  options: string[];
  unit: string;
  hint: string;
  calc: CustomFieldCalc | null;
  sort: number;
}

export const CUSTOM_FIELD_LIMITS = { fields: 50, options: 40, bands: 10, label: 60, option: 60, text: 500, hint: 300 } as const;

/** Zahlenfelder, aus denen berechnete Felder Stufen bilden können. */
export const CALC_SOURCES = ["plant_kwp", "plant_storage_kwh", "plant_year", "eeg_end_year", "distance_km", "drive_min", "score"] as const;

export const CF_PREFIX = "cf:";
export type CustomFieldRef = `cf:${string}`;
const ID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
export const isCustomFieldRef = (f: string): f is CustomFieldRef => f.startsWith(CF_PREFIX) && ID_RE.test(f.slice(CF_PREFIX.length));
export const customFieldId = (f: string) => f.slice(CF_PREFIX.length);

const KEY_RE = /^[a-z][a-z0-9_]{1,29}$/;
const RESERVED_KEYS = new Set(["unsubscribe_url", "survey_url", "email", "id"]);

/** Vorschlag für den Platzhalter-Namen aus der Bezeichnung („Letzte Wartung“ → letzte_wartung). */
export function suggestFieldKey(label: string): string {
  const k = label
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 30);
  return /^[a-z]/.test(k) ? k : `feld_${k}`.slice(0, 30);
}

export type FieldError =
  | "label_missing"
  | "key_invalid"
  | "key_reserved"
  | "type_invalid"
  | "options_missing"
  | "calc_source_invalid"
  | "calc_bands_invalid";

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && /^-?\d{1,9}([.,]\d{1,3})?$/.test(v.trim())) return Number(v.trim().replace(",", "."));
  return null;
};

/**
 * Prüft die Angaben eines Feldes. `existing` = bisheriges Feld (Typ und Schlüssel sind dann fest).
 * `numberFieldIds` = IDs eigener Zahlenfelder (mögliche Quellen berechneter Felder).
 */
export function normalizeCustomField(
  input: unknown,
  existing: CustomField | null,
  numberFieldIds: string[] = [],
): { ok: true; field: Omit<CustomField, "id" | "sort"> } | { ok: false; error: FieldError } {
  const v = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const label = clean(v.label, CUSTOM_FIELD_LIMITS.label);
  if (!label) return { ok: false, error: "label_missing" };
  const type = existing?.type ?? (CUSTOM_FIELD_TYPES.some((t) => t.id === v.type) ? (v.type as CustomFieldType) : null);
  if (!type) return { ok: false, error: "type_invalid" };
  let key = existing?.key ?? (clean(v.key, 30).toLowerCase() || suggestFieldKey(label));
  if (!existing) {
    if (!KEY_RE.test(key)) return { ok: false, error: "key_invalid" };
    if (RESERVED_KEYS.has(key) || PLACEHOLDER_KEYS.includes(key)) return { ok: false, error: "key_reserved" };
  }
  key = key.toLowerCase();
  let options: string[] = [];
  if (type === "select") {
    const seen = new Set<string>();
    for (const o of Array.isArray(v.options) ? v.options : []) {
      const s = clean(o, CUSTOM_FIELD_LIMITS.option);
      if (s && !seen.has(s.toLowerCase())) {
        seen.add(s.toLowerCase());
        options.push(s);
      }
      if (options.length >= CUSTOM_FIELD_LIMITS.options) break;
    }
    if (!options.length) return { ok: false, error: "options_missing" };
  }
  let calc: CustomFieldCalc | null = null;
  if (type === "calc") {
    const c = (v.calc && typeof v.calc === "object" ? v.calc : {}) as { source?: unknown; bands?: unknown };
    const source = typeof c.source === "string" ? c.source : "";
    const validSource =
      (CALC_SOURCES as readonly string[]).includes(source) || (isCustomFieldRef(source) && numberFieldIds.includes(customFieldId(source)));
    if (!validSource) return { ok: false, error: "calc_source_invalid" };
    const raw = Array.isArray(c.bands) ? c.bands.slice(0, CUSTOM_FIELD_LIMITS.bands) : [];
    const bands: CalcBand[] = [];
    const labels = new Set<string>();
    for (let i = 0; i < raw.length; i++) {
      const b = (raw[i] && typeof raw[i] === "object" ? raw[i] : {}) as { label?: unknown; max?: unknown };
      const l = clean(b.label, CUSTOM_FIELD_LIMITS.option);
      const last = i === raw.length - 1;
      const max = last ? null : num(b.max);
      if (!l || labels.has(l.toLowerCase())) return { ok: false, error: "calc_bands_invalid" };
      if (!last && (max === null || (bands.length && max <= bands[bands.length - 1]!.max!))) return { ok: false, error: "calc_bands_invalid" };
      labels.add(l.toLowerCase());
      bands.push({ label: l, max });
    }
    if (bands.length < 2) return { ok: false, error: "calc_bands_invalid" };
    calc = { source, bands };
  }
  return {
    ok: true,
    field: {
      key,
      label,
      type,
      options,
      unit: type === "number" ? clean(v.unit, 12) : "",
      hint: clean(v.hint, CUSTOM_FIELD_LIMITS.hint),
      calc,
    },
  };
}

/** Feldart im Baukasten. */
export function customFieldKind(type: CustomFieldType): SegmentFieldMeta["kind"] {
  return type === "select" || type === "calc" ? "options" : type === "boolean" ? "boolean" : type === "number" ? "number" : type === "date" ? "date" : "text";
}

/** Anzeige im Baukasten (Feldauswahl, Bedingungszeile). */
export function customFieldMeta(f: CustomField, sourceLabel?: string): SegmentFieldMeta {
  return {
    label: f.label,
    kind: customFieldKind(f.type),
    cat: "custom",
    src: f.type === "calc" ? `berechnet${sourceLabel ? ` aus ${sourceLabel}` : ""}` : "eigenes Feld",
    unit: f.unit || undefined,
    hint:
      f.hint ||
      (f.type === "calc" && f.calc ? describeBands(f.calc.bands) : f.type === "text" ? "genauer Wert (ohne Groß/klein), mehrere mit Komma" : undefined),
  };
}

const de = (n: number) => n.toLocaleString("de-DE", { maximumFractionDigits: 3 });

/** „klein: bis 10 · mittel: bis 30 · groß: darüber“ */
export function describeBands(bands: CalcBand[]): string {
  return bands.map((b, i) => `${b.label}: ${b.max !== null ? `bis ${de(b.max)}` : i === 0 ? "alle" : `über ${de(bands[i - 1]!.max!)}`}`).join(" · ");
}

/** Stufe zu einer Zahl (null = kein Wert). */
export function calcBand(bands: CalcBand[], value: number | null | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  for (const b of bands) if (b.max === null || value <= b.max) return b.label;
  return null;
}

const TRUE_WORDS = new Set(["1", "ja", "j", "yes", "y", "true", "wahr", "x", "✓"]);
const FALSE_WORDS = new Set(["0", "nein", "n", "no", "false", "falsch", "-"]);

/**
 * Prüft einen Wert für ein gepflegtes Feld.
 * Ergebnis: `value` = gespeicherter Text (null = Wert löschen), `num` = Zahl für Vergleiche (Zahl-Felder).
 */
export function normalizeFieldValue(
  f: Pick<CustomField, "type" | "options">,
  raw: unknown,
): { ok: true; value: string | null; num: number | null } | { ok: false; error: "value_invalid" | "option_unknown" | "not_editable" } {
  if (f.type === "calc") return { ok: false, error: "not_editable" };
  if (raw === null || raw === undefined) return { ok: true, value: null, num: null };
  const s = typeof raw === "number" || typeof raw === "boolean" ? String(raw === true ? "1" : raw === false ? "0" : raw) : typeof raw === "string" ? raw.trim() : null;
  if (s === null) return { ok: false, error: "value_invalid" };
  if (s === "") return { ok: true, value: null, num: null };
  switch (f.type) {
    case "boolean": {
      const l = s.toLowerCase();
      if (TRUE_WORDS.has(l)) return { ok: true, value: "1", num: 1 };
      if (FALSE_WORDS.has(l)) return { ok: true, value: "0", num: 0 };
      return { ok: false, error: "value_invalid" };
    }
    case "number": {
      // 1.234,5 (deutsch) und 1234.5 erlauben.
      const t = /^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s) ? s.replace(/\./g, "").replace(",", ".") : s.replace(",", ".");
      const n = Number(t);
      if (!/^-?\d+(\.\d+)?$/.test(t) || !Number.isFinite(n) || Math.abs(n) > 1e12) return { ok: false, error: "value_invalid" };
      return { ok: true, value: String(n), num: n };
    }
    case "date": {
      const iso = toIsoDate(s);
      return iso ? { ok: true, value: iso, num: null } : { ok: false, error: "value_invalid" };
    }
    case "select": {
      const o = f.options.find((x) => x.toLowerCase() === s.toLowerCase());
      return o ? { ok: true, value: o, num: null } : { ok: false, error: "option_unknown" };
    }
    default:
      return { ok: true, value: s.replace(/\s+/g, " ").slice(0, CUSTOM_FIELD_LIMITS.text), num: null };
  }
}

/** JJJJ-MM-TT oder TT.MM.JJJJ (auch T.M.JJJJ) → JJJJ-MM-TT; ungültig → null. */
export function toIsoDate(s: string): string | null {
  let y: number, m: number, d: number;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  const ger = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s.trim());
  if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (ger) [y, m, d] = [Number(ger[3]), Number(ger[2]), Number(ger[1])];
  else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d || y < 1900 || y > 2200) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Anzeige eines gespeicherten Wertes (Kontaktfenster, Platzhalter). */
export function formatFieldValue(f: Pick<CustomField, "type" | "unit">, value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  if (f.type === "boolean") return value === "1" ? "ja" : "nein";
  if (f.type === "date") {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    return m ? `${m[3]}.${m[2]}.${m[1]}` : value;
  }
  if (f.type === "number") {
    const n = Number(value);
    return Number.isFinite(n) ? `${de(n)}${f.unit ? ` ${f.unit}` : ""}` : value;
  }
  return value;
}

/** Liest eine Zeile aus der Datenbank (config = JSON mit options/unit/hint/calc). */
export function customFieldFromRow(r: { id: string; key: string; label: string; type: string; config: string | null; sort: number }): CustomField {
  let cfg: Partial<CustomField> = {};
  try {
    cfg = r.config ? (JSON.parse(r.config) as Partial<CustomField>) : {};
  } catch {
    cfg = {};
  }
  return {
    id: r.id,
    key: r.key,
    label: r.label,
    type: r.type as CustomFieldType,
    options: Array.isArray(cfg.options) ? cfg.options : [],
    unit: typeof cfg.unit === "string" ? cfg.unit : "",
    hint: typeof cfg.hint === "string" ? cfg.hint : "",
    calc: cfg.calc && typeof cfg.calc === "object" ? (cfg.calc as CustomFieldCalc) : null,
    sort: r.sort,
  };
}

export const customFieldConfig = (f: Pick<CustomField, "options" | "unit" | "hint" | "calc">) =>
  JSON.stringify({ options: f.options, unit: f.unit, hint: f.hint, calc: f.calc });
