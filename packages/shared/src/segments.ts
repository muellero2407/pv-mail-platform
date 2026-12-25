import { customFieldId, isCustomFieldRef, type CustomFieldRef } from "./custom-fields.js";

/**
 * Zielgruppen (Segmente): Regeln, nach denen Newsletter-Empfänger ausgewählt werden.
 * Gilt immer zusätzlich: Status `subscribed`, E-Mail vorhanden, nicht auf der Sperrliste.
 */

export type SegmentField =
  | "contact_type"
  | "crm_tag"
  | "tag"
  | "deal_status"
  | "project_type"
  | "has_deal"
  | "postal_code"
  | "city"
  | "source"
  | "lead_source"
  | "in_crm"
  | "score_level"
  | "lifecycle_stage"
  | "first_channel"
  | "active_within"
  | "email_type"
  | "energy_type"
  | "nps_category"
  | "phone_type"
  | "distance"
  | "drive_time"
  | "district"
  | "grid_operator"
  | "has_plant"
  | "plant_storage"
  | "eeg_end"
  | "market_storage_rate"
  | "market_eeg"
  | "distance_km"
  | "drive_min"
  | "plant_kwp"
  | "plant_storage_kwh"
  | "plant_year"
  | "eeg_end_year"
  | "score"
  | "in_segment";

/**
 * any = trifft auf einen der Werte zu, none = auf keinen; yes/no für Ja/Nein-Felder;
 * lt/gt/between/empty/set für Zahlen; in/notin für „ist in Zielgruppe“.
 */
export type SegmentOp =
  | "any"
  | "none"
  | "yes"
  | "no"
  | "lt"
  | "gt"
  | "between"
  | "empty"
  | "set"
  | "in"
  | "notin"
  /** Datum: in den letzten / nächsten N Tagen, vor mehr als N Tagen. */
  | "within"
  | "next"
  | "older";

export interface SegmentRule {
  /** Feste Felder oder eigene Felder (`cf:<ID>`, siehe custom-fields.ts). */
  field: SegmentField | CustomFieldRef;
  op: SegmentOp;
  values: string[];
}

/** Untergruppe: eigene Verknüpfung (alle/mindestens eine) über ihre Regeln. */
export interface SegmentGroup {
  match: "all" | "any";
  rules: SegmentRule[];
}

export interface SegmentDefinition {
  version: 1;
  match: "all" | "any";
  rules: SegmentRule[];
  /** Untergruppen, verknüpft mit den Regeln über `match` (z. B. „(A und B) oder (C und D)“). */
  groups?: SegmentGroup[];
}

export type FieldKind = "options" | "text" | "boolean" | "number" | "date" | "segment";

export type SegmentCategory = "contact" | "region" | "plant" | "crm" | "behavior" | "segments" | "custom";

export const SEGMENT_CATEGORIES: { id: SegmentCategory; label: string }[] = [
  { id: "contact", label: "Kontakt & Herkunft" },
  { id: "region", label: "Region & Umkreis" },
  { id: "plant", label: "PV-Anlage (Register)" },
  { id: "crm", label: "Photovate" },
  { id: "behavior", label: "Verhalten & Interessen" },
  { id: "segments", label: "Zielgruppen" },
  { id: "custom", label: "Eigene Felder" },
];

export interface SegmentFieldMeta {
  label: string;
  kind: FieldKind;
  hint?: string;
  /** Themenbereich in der Feldauswahl. */
  cat?: SegmentCategory;
  /** Datenquelle, wird in der Feldauswahl angezeigt. */
  src?: string;
  /** Einheit bei Zahlen. */
  unit?: string;
  /** Alte Feldvariante: wirkt weiter, wird aber nicht mehr zur Auswahl angeboten. */
  legacy?: boolean;
  /** Nur in Zielgruppen (nicht in Automations-Bedingungen oder Baustein-Bedingungen). */
  segmentsOnly?: boolean;
}

export const SEGMENT_FIELDS: Record<SegmentField, SegmentFieldMeta> = {
  contact_type: { label: "Kontaktart (Photovate)", kind: "options", cat: "crm", src: "Photovate" },
  crm_tag: { label: "Photovate-Tag", kind: "options", cat: "crm", src: "Photovate" },
  tag: { label: "Eigenes Merkmal", kind: "options", hint: "z. B. Interessen aus Klicks (ab Statistik-Ausbau)", cat: "behavior", src: "Cockpit" },
  deal_status: { label: "Projektstatus (Photovate)", kind: "options", hint: "mindestens ein Projekt mit diesem Status", cat: "crm", src: "Photovate" },
  project_type: { label: "Projektart (Photovate)", kind: "options", cat: "crm", src: "Photovate" },
  has_deal: { label: "Hat ein Projekt in Photovate", kind: "boolean", cat: "crm", src: "Photovate" },
  postal_code: { label: "PLZ beginnt mit", kind: "text", hint: "mehrere mit Komma, z. B. 90, 91, 8", cat: "contact", src: "Kontakt" },
  city: { label: "Ort", kind: "text", hint: "mehrere mit Komma", cat: "contact", src: "Kontakt" },
  source: { label: "Herkunft des Kontakts", kind: "options", cat: "contact", src: "Cockpit" },
  lead_source: { label: "Hat eine Anfrage gestellt über", kind: "options", cat: "contact", src: "Anfragen" },
  in_crm: { label: "In Photovate vorhanden", kind: "boolean", cat: "crm", src: "Photovate" },
  score_level: { label: "Lead-Score-Stufe", kind: "options", hint: "aus Einstellungen → Lead-Scoring (heiß/warm/kalt)", cat: "behavior", src: "Lead-Scoring" },
  lifecycle_stage: { label: "Phase", kind: "options", hint: "Kunde = Projekt mit Auftragsstatus (Einstellungen → Auswertung), Im Vertrieb = Projekt in Photovate, Interessent = Anfrage gestellt", cat: "contact", src: "berechnet" },
  first_channel: { label: "Erstkontakt über", kind: "options", hint: "wie der Kontakt zum ersten Mal zu uns kam", cat: "contact", src: "berechnet" },
  active_within: { label: "Aktiv in den letzten", kind: "options", hint: "echte Klicks/Öffnungen, Anfragen, Anmeldungen", cat: "behavior", src: "Klicks, Anfragen, Anmeldungen" },
  email_type: { label: "E-Mail-Art", kind: "options", cat: "contact", src: "berechnet" },
  nps_category: { label: "Zufriedenheit (letzte Antwort)", kind: "options", hint: "letzte Antwort auf die Zufriedenheitsfrage (0–10) aus einer Mail: begeistert 9–10, zufrieden 7–8, kritisch 0–6, oder noch keine Antwort.", cat: "behavior", src: "Zufriedenheitsumfrage" },
  energy_type: { label: "Beratungstyp (Energiekonzept)", kind: "options", hint: "aus dem Energiekonzept auf der Website: A Macher, B Netzwerker, C Beständige, D Analytiker – eigenes Modell, kein Persönlichkeitstest. Gewertet wird der Haupttyp.", cat: "behavior", src: "Energiekonzept" },
  distance: { label: "Im Umkreis von", kind: "options", hint: "Luftlinie von der PLZ des Kontakts zum Firmensitz (Einstellungen → Umkreis & Regionen)", cat: "region", src: "berechnet aus PLZ", legacy: true },
  drive_time: { label: "Fahrzeit bis", kind: "options", hint: "Auto, vom Firmensitz zur PLZ des Kontakts (OpenRouteService; nur wenn eingerichtet)", cat: "region", src: "OpenRouteService", legacy: true },
  district: { label: "Landkreis / kreisfreie Stadt", kind: "options", hint: "aus der PLZ", cat: "region", src: "berechnet aus PLZ" },
  has_plant: { label: "Hat PV-Anlage (Register)", kind: "boolean", hint: "im Kontakt zugeordnete Anlage aus dem Marktstammdatenregister", cat: "plant", src: "Register / PDF" },
  plant_storage: { label: "Hat Batteriespeicher (Register)", kind: "boolean", hint: "nur Kontakte mit zugeordneter Anlage", cat: "plant", src: "Register / PDF" },
  eeg_end: { label: "EEG-Vergütung der Anlage", kind: "options", hint: "endet am 31.12. des 20. Jahres nach Inbetriebnahme", cat: "plant", src: "berechnet" },
  market_storage_rate: { label: "PLZ: Speicherquote unter", kind: "options", hint: "Anteil der PV-Anlagen mit Speicher in der PLZ des Kontakts (Register)", cat: "region", src: "Register (PLZ-Statistik)" },
  market_eeg: { label: "PLZ: Anlagen mit auslaufender EEG-Vergütung", kind: "options", hint: "bereits ausgelaufen oder in den nächsten 2 Jahren, Anzahl in der PLZ", cat: "region", src: "Register (PLZ-Statistik)" },
  grid_operator: { label: "Netzbetreiber (Strom)", kind: "options", hint: "aus PLZ/Ort laut Marktstammdatenregister oder von Hand im Kontakt gesetzt", cat: "region", src: "Marktstammdatenregister" },
  distance_km: { label: "Entfernung zum Firmensitz", kind: "number", unit: "km", cat: "region", src: "berechnet aus PLZ", hint: "Luftlinie von der PLZ des Kontakts zum Firmensitz (Einstellungen → Umkreis & Regionen). Ohne bekannte PLZ: leer." },
  drive_min: { label: "Fahrzeit vom Firmensitz", kind: "number", unit: "Min.", cat: "region", src: "OpenRouteService", hint: "Auto, vom Firmensitz zur PLZ des Kontakts (nur wenn eingerichtet)." },
  plant_kwp: { label: "Anlagenleistung", kind: "number", unit: "kWp", cat: "plant", src: "Register / PDF", hint: "Summe der PV-Leistung aller zugeordneten Anlagen. Ohne Anlage: leer." },
  plant_storage_kwh: { label: "Speicherkapazität", kind: "number", unit: "kWh", cat: "plant", src: "Register / PDF", hint: "Summe der Speicher der zugeordneten Anlagen. Ohne Speicher: leer." },
  plant_year: { label: "Inbetriebnahme (Jahr)", kind: "number", cat: "plant", src: "Register / PDF", hint: "Jahr der ersten PV-Anlage. Für „älter als 10 Jahre“: kleiner als das Jahr vor 10 Jahren." },
  eeg_end_year: { label: "EEG-Vergütung endet (Jahr)", kind: "number", cat: "plant", src: "berechnet", hint: "31.12. des Inbetriebnahmejahres + 20 Jahre." },
  score: { label: "Lead-Score (Punkte)", kind: "number", unit: "Punkte", cat: "behavior", src: "Lead-Scoring", hint: "Punktzahl aus Einstellungen → Lead-Scoring." },
  in_segment: { label: "Ist in Zielgruppe", kind: "segment", cat: "segments", src: "Zielgruppen", segmentsOnly: true, hint: "Eine gespeicherte Zielgruppe als Baustein verwenden – oder ausschließen (nur deren Bedingungen, ohne Empfänger-Grundregel)." },
  phone_type: { label: "Telefon-Art", kind: "options", hint: "Mobil = deutsche Handynummer (wichtig für WhatsApp)", cat: "contact", src: "berechnet" },
};

/** EEG-Ende der zugeordneten Anlage. */
export const EEG_END_OPTIONS = ["ended", "0", "1", "2"] as const;
export const EEG_END_LABEL: Record<(typeof EEG_END_OPTIONS)[number], string> = {
  ended: "bereits ausgelaufen",
  "0": "endet dieses Jahr",
  "1": "endet nächstes Jahr",
  "2": "endet übernächstes Jahr",
};
export const MARKET_STORAGE_OPTIONS = ["20", "30", "40", "50"];
export const MARKET_EEG_OPTIONS = ["10", "25", "50", "100"];

/** Umkreis-Auswahl in km. */
export const DISTANCE_OPTIONS = ["10", "25", "50", "75", "100", "150", "200"];

/** Fahrzeit-Auswahl in Minuten. */
export const DRIVE_TIME_OPTIONS = ["15", "30", "45", "60", "90", "120"];

export const SEGMENT_LIMITS = { rules: 15, groups: 6, groupRules: 10, values: 40, nameLength: 120, refDepth: 3 } as const;

/** Vergleiche je Feldart (erster Eintrag = Standard). */
export const OPS_BY_KIND: Record<FieldKind, { op: SegmentOp; label: string }[]> = {
  options: [
    { op: "any", label: "ist einer von" },
    { op: "none", label: "ist keiner von" },
  ],
  text: [
    { op: "any", label: "ist einer von" },
    { op: "none", label: "ist keiner von" },
  ],
  boolean: [
    { op: "yes", label: "ja" },
    { op: "no", label: "nein" },
  ],
  number: [
    { op: "lt", label: "kleiner als" },
    { op: "gt", label: "größer als" },
    { op: "between", label: "zwischen" },
    { op: "set", label: "ist vorhanden" },
    { op: "empty", label: "ist leer" },
  ],
  date: [
    { op: "within", label: "in den letzten … Tagen" },
    { op: "next", label: "in den nächsten … Tagen" },
    { op: "older", label: "vor mehr als … Tagen" },
    { op: "lt", label: "vor dem" },
    { op: "gt", label: "nach dem" },
    { op: "between", label: "zwischen" },
    { op: "set", label: "ist vorhanden" },
    { op: "empty", label: "ist leer" },
  ],
  segment: [
    { op: "in", label: "ist in" },
    { op: "notin", label: "ist nicht in" },
  ],
};

/** Feste Felder: Feldart aus SEGMENT_FIELDS; eigene Felder brauchen die Feldart vom Aufrufer. */
const kindOf = (field: string, kind?: FieldKind): FieldKind | undefined => kind ?? SEGMENT_FIELDS[field as SegmentField]?.kind;

/** Beschriftung eines Vergleichs (PLZ: „beginnt mit“). */
export function opLabel(field: string, op: SegmentOp, kind?: FieldKind): string {
  if (field === "postal_code") return op === "none" ? "beginnt mit keinem von" : "beginnt mit einem von";
  const k = kindOf(field, kind);
  return (k && OPS_BY_KIND[k].find((o) => o.op === op)?.label) || op;
}

export const defaultOp = (field: string, kind?: FieldKind): SegmentOp => OPS_BY_KIND[kindOf(field, kind) ?? "options"][0]!.op;

/** Ist die Regel vollständig (sonst wird sie beim Speichern verworfen)? Eigene Felder: Feldart mitgeben. */
export function ruleComplete(r: { field: string; op: SegmentOp; values: string[] }, kind?: FieldKind): boolean {
  const k = kindOf(r.field, kind);
  if (r.op === "yes" || r.op === "no" || r.op === "set" || r.op === "empty") return true;
  if (k === "boolean") return true;
  if (r.op === "within" || r.op === "next" || r.op === "older") return r.values.length === 1 && DAYS_RE.test(r.values[0] ?? "");
  if (r.op === "lt" || r.op === "gt" || r.op === "between") {
    const re = k === "date" ? DATE_RE : NUMBER_RE;
    const ok = r.values.filter((x) => re.test(String(x).replace(",", ".")));
    return ok.length === (r.op === "between" ? 2 : 1) && ok.length === r.values.length;
  }
  return r.values.length > 0;
}

const SEGMENT_ID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const NUMBER_RE = /^-?\d{1,9}(\.\d{1,3})?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAYS_RE = /^\d{1,5}$/;

/** Regel auf ein eigenes Feld (Feldart beim Prüfen unbekannt → Werte nach Vergleich geprüft). */
function normalizeCustomRule(field: CustomFieldRef, op: string, raw: string[]): SegmentRule | null {
  const o = op as SegmentOp;
  switch (o) {
    case "yes":
    case "no":
    case "set":
    case "empty":
      return { field, op: o, values: [] };
    case "within":
    case "next":
    case "older": {
      const d = raw[0] ?? "";
      return DAYS_RE.test(d) && Number(d) > 0 ? { field, op: o, values: [String(Number(d))] } : null;
    }
    case "lt":
    case "gt":
    case "between": {
      const need = o === "between" ? 2 : 1;
      const dates = raw.filter((x) => DATE_RE.test(x));
      let vals = dates.length >= need ? dates.slice(0, need) : raw.map((x) => x.replace(",", ".")).filter((x) => NUMBER_RE.test(x)).slice(0, need);
      if (vals.length < need) return null;
      const isDate = DATE_RE.test(vals[0]!);
      if (need === 2 && (isDate ? vals[0]! > vals[1]! : Number(vals[0]) > Number(vals[1]))) vals = [vals[1]!, vals[0]!];
      return { field, op: o, values: vals };
    }
    case "any":
    case "none": {
      const vals = [...new Set(raw.map((x) => x.slice(0, 100)))].slice(0, SEGMENT_LIMITS.values);
      return vals.length ? { field, op: o, values: vals } : null;
    }
    default:
      return null;
  }
}

export const EMPTY_SEGMENT: SegmentDefinition = { version: 1, match: "all", rules: [] };

/** Prüft eine einzelne Regel; null = ungültig oder unvollständig. */
export function normalizeRule(r: unknown): SegmentRule | null {
  if (!r || typeof r !== "object") return null;
  const { field, op, values } = r as { field?: unknown; op?: unknown; values?: unknown };
  if (typeof field !== "string" || typeof op !== "string") return null;
  let vals = Array.isArray(values) ? values.filter((x): x is string | number => typeof x === "string" || typeof x === "number").map((x) => String(x).trim()).filter(Boolean) : [];
  if (isCustomFieldRef(field)) return normalizeCustomRule(`cf:${customFieldId(field)}`, op, vals);
  if (!(field in SEGMENT_FIELDS)) return null;
  const f = field as SegmentField;
  const kind = SEGMENT_FIELDS[f].kind;
  if (!OPS_BY_KIND[kind].some((o) => o.op === op)) return null;
  if (kind === "boolean") return { field: f, op: op as SegmentOp, values: [] };
  if (kind === "number") {
    if (op === "set" || op === "empty") return { field: f, op: op as SegmentOp, values: [] };
    vals = vals.map((x) => x.replace(",", ".")).filter((x) => NUMBER_RE.test(x));
    const need = op === "between" ? 2 : 1;
    if (vals.length < need) return null;
    vals = vals.slice(0, need);
    if (need === 2 && Number(vals[0]) > Number(vals[1])) vals = [vals[1]!, vals[0]!];
    return { field: f, op: op as SegmentOp, values: vals };
  }
  if (kind === "segment") {
    const id = vals.find((x) => SEGMENT_ID_RE.test(x));
    return id ? { field: f, op: op as SegmentOp, values: [id] } : null;
  }
  if (f === "postal_code") vals = vals.filter((x) => /^[0-9A-Za-z]{1,10}$/.test(x));
  if (f === "distance") vals = vals.filter((x) => DISTANCE_OPTIONS.includes(x));
  if (f === "drive_time") vals = vals.filter((x) => DRIVE_TIME_OPTIONS.includes(x));
  if (f === "district") vals = vals.filter((x) => /^\d{1,8}$/.test(x));
  if (f === "eeg_end") vals = vals.filter((x) => (EEG_END_OPTIONS as readonly string[]).includes(x));
  if (f === "market_storage_rate") vals = vals.filter((x) => MARKET_STORAGE_OPTIONS.includes(x));
  if (f === "market_eeg") vals = vals.filter((x) => MARKET_EEG_OPTIONS.includes(x));
  if (f === "grid_operator") vals = vals.filter((x) => /^SNB\d{6,20}$/.test(x));
  if (f === "active_within") vals = vals.filter((x) => ["30", "90", "180", "365"].includes(x));
  if (f === "score_level") vals = vals.filter((x) => x === "hot" || x === "warm" || x === "cold");
  vals = [...new Set(vals.map((x) => x.slice(0, 100)))].slice(0, SEGMENT_LIMITS.values);
  if (vals.length === 0) return null;
  return { field: f, op: op as SegmentOp, values: vals };
}

const normalizeRules = (raw: unknown, max: number): SegmentRule[] => {
  const out: SegmentRule[] = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    const n = normalizeRule(r);
    if (n) out.push(n);
    if (out.length >= max) break;
  }
  return out;
};

/** Prüft eine Zielgruppen-Definition; unbekannte Felder/Werte und leere Gruppen werden verworfen. */
export function normalizeSegment(input: unknown): SegmentDefinition {
  const v = (input && typeof input === "object" ? input : {}) as { match?: unknown; rules?: unknown; groups?: unknown };
  const rules = normalizeRules(v.rules, SEGMENT_LIMITS.rules);
  const groups: SegmentGroup[] = [];
  for (const g of Array.isArray(v.groups) ? v.groups : []) {
    if (!g || typeof g !== "object") continue;
    const gr = g as { match?: unknown; rules?: unknown };
    const gRules = normalizeRules(gr.rules, SEGMENT_LIMITS.groupRules);
    if (gRules.length) groups.push({ match: gr.match === "any" ? "any" : "all", rules: gRules });
    if (groups.length >= SEGMENT_LIMITS.groups) break;
  }
  const def: SegmentDefinition = { version: 1, match: v.match === "any" ? "any" : "all", rules };
  if (groups.length) def.groups = groups;
  return def;
}

/** Alle Regeln der Definition (inkl. Gruppen), in Anzeigereihenfolge. */
export const allRules = (def: SegmentDefinition): SegmentRule[] => [...def.rules, ...(def.groups ?? []).flatMap((g) => g.rules)];

/** IDs der Zielgruppen, auf die diese Definition verweist („ist in Zielgruppe“). */
export const segmentRefs = (def: SegmentDefinition): string[] => [...new Set(allRules(def).filter((r) => r.field === "in_segment").map((r) => r.values[0]!))];

/** Hat die Definition überhaupt Bedingungen? */
/** IDs der eigenen Felder, die die Definition verwendet. */
export const customFieldRefs = (def: SegmentDefinition): string[] => [...new Set(allRules(def).filter((r) => isCustomFieldRef(r.field)).map((r) => customFieldId(r.field)))];

export const hasConditions = (def: SegmentDefinition): boolean => def.rules.length > 0 || (def.groups?.length ?? 0) > 0;

/** Teilt eine Texteingabe („90, 91 8“) in einzelne Werte. */
export const splitValues = (s: string): string[] =>
  s
    .split(/[,;\n]+/)
    .map((x) => x.trim())
    .filter(Boolean);
