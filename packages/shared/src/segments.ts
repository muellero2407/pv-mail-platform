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
  | "phone_type"
  | "distance"
  | "drive_time"
  | "district"
  | "grid_operator"
  | "has_plant"
  | "plant_storage"
  | "eeg_end"
  | "market_storage_rate"
  | "market_eeg";

/** any = trifft auf einen der Werte zu, none = auf keinen; yes/no für Ja/Nein-Felder. */
export type SegmentOp = "any" | "none" | "yes" | "no";

export interface SegmentRule {
  field: SegmentField;
  op: SegmentOp;
  values: string[];
}

export interface SegmentDefinition {
  version: 1;
  match: "all" | "any";
  rules: SegmentRule[];
}

export type FieldKind = "options" | "text" | "boolean";

export const SEGMENT_FIELDS: Record<SegmentField, { label: string; kind: FieldKind; hint?: string }> = {
  contact_type: { label: "Kontaktart (Photovate)", kind: "options" },
  crm_tag: { label: "Photovate-Tag", kind: "options" },
  tag: { label: "Eigenes Merkmal", kind: "options", hint: "z. B. Interessen aus Klicks (ab Statistik-Ausbau)" },
  deal_status: { label: "Projektstatus (Photovate)", kind: "options", hint: "mindestens ein Projekt mit diesem Status" },
  project_type: { label: "Projektart (Photovate)", kind: "options" },
  has_deal: { label: "Hat ein Projekt in Photovate", kind: "boolean" },
  postal_code: { label: "PLZ beginnt mit", kind: "text", hint: "mehrere mit Komma, z. B. 90, 91, 8" },
  city: { label: "Ort", kind: "text", hint: "mehrere mit Komma" },
  source: { label: "Herkunft des Kontakts", kind: "options" },
  lead_source: { label: "Hat eine Anfrage gestellt über", kind: "options" },
  in_crm: { label: "In Photovate vorhanden", kind: "boolean" },
  score_level: { label: "Lead-Score-Stufe", kind: "options", hint: "aus Einstellungen → Lead-Scoring (heiß/warm/kalt)" },
  lifecycle_stage: { label: "Phase", kind: "options", hint: "Kunde = Projekt mit Auftragsstatus (Einstellungen → Auswertung), Im Vertrieb = Projekt in Photovate, Interessent = Anfrage gestellt" },
  first_channel: { label: "Erstkontakt über", kind: "options", hint: "wie der Kontakt zum ersten Mal zu uns kam" },
  active_within: { label: "Aktiv in den letzten", kind: "options", hint: "echte Klicks/Öffnungen, Anfragen, Anmeldungen" },
  email_type: { label: "E-Mail-Art", kind: "options" },
  distance: { label: "Im Umkreis von", kind: "options", hint: "Luftlinie von der PLZ des Kontakts zum Firmensitz (Einstellungen → Umkreis & Regionen)" },
  drive_time: { label: "Fahrzeit bis", kind: "options", hint: "Auto, vom Firmensitz zur PLZ des Kontakts (OpenRouteService; nur wenn eingerichtet)" },
  district: { label: "Landkreis / kreisfreie Stadt", kind: "options", hint: "aus der PLZ" },
  has_plant: { label: "Hat PV-Anlage (Register)", kind: "boolean", hint: "im Kontakt zugeordnete Anlage aus dem Marktstammdatenregister" },
  plant_storage: { label: "Hat Batteriespeicher (Register)", kind: "boolean", hint: "nur Kontakte mit zugeordneter Anlage" },
  eeg_end: { label: "EEG-Vergütung der Anlage", kind: "options", hint: "endet am 31.12. des 20. Jahres nach Inbetriebnahme" },
  market_storage_rate: { label: "PLZ: Speicherquote unter", kind: "options", hint: "Anteil der PV-Anlagen mit Speicher in der PLZ des Kontakts (Register)" },
  market_eeg: { label: "PLZ: Anlagen mit auslaufender EEG-Vergütung", kind: "options", hint: "bereits ausgelaufen oder in den nächsten 2 Jahren, Anzahl in der PLZ" },
  grid_operator: { label: "Netzbetreiber (Strom)", kind: "options", hint: "aus PLZ/Ort laut Marktstammdatenregister oder von Hand im Kontakt gesetzt" },
  phone_type: { label: "Telefon-Art", kind: "options", hint: "Mobil = deutsche Handynummer (wichtig für WhatsApp)" },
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

export const SEGMENT_LIMITS = { rules: 15, values: 40, nameLength: 120 } as const;

export const EMPTY_SEGMENT: SegmentDefinition = { version: 1, match: "all", rules: [] };

/** Prüft eine Zielgruppen-Definition; unbekannte Felder/Werte werden verworfen. */
export function normalizeSegment(input: unknown): SegmentDefinition {
  const v = (input && typeof input === "object" ? input : {}) as { match?: unknown; rules?: unknown };
  const rules: SegmentRule[] = [];
  for (const r of Array.isArray(v.rules) ? v.rules : []) {
    if (!r || typeof r !== "object") continue;
    const { field, op, values } = r as { field?: unknown; op?: unknown; values?: unknown };
    if (typeof field !== "string" || !(field in SEGMENT_FIELDS)) continue;
    const kind = SEGMENT_FIELDS[field as SegmentField].kind;
    const okOp = kind === "boolean" ? op === "yes" || op === "no" : op === "any" || op === "none";
    if (!okOp) continue;
    let vals = Array.isArray(values) ? values.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean) : [];
    if (field === "postal_code") vals = vals.filter((x) => /^[0-9A-Za-z]{1,10}$/.test(x));
    if (field === "distance") vals = vals.filter((x) => DISTANCE_OPTIONS.includes(x));
    if (field === "drive_time") vals = vals.filter((x) => DRIVE_TIME_OPTIONS.includes(x));
    if (field === "district") vals = vals.filter((x) => /^\d{1,8}$/.test(x));
    if (field === "eeg_end") vals = vals.filter((x) => (EEG_END_OPTIONS as readonly string[]).includes(x));
    if (field === "market_storage_rate") vals = vals.filter((x) => MARKET_STORAGE_OPTIONS.includes(x));
    if (field === "market_eeg") vals = vals.filter((x) => MARKET_EEG_OPTIONS.includes(x));
    if (field === "grid_operator") vals = vals.filter((x) => /^SNB\d{6,20}$/.test(x));
    if (field === "active_within") vals = vals.filter((x) => ["30", "90", "180", "365"].includes(x));
    if (field === "score_level") vals = vals.filter((x) => x === "hot" || x === "warm" || x === "cold");
    vals = [...new Set(vals.map((x) => x.slice(0, 100)))].slice(0, SEGMENT_LIMITS.values);
    if (kind !== "boolean" && vals.length === 0) continue;
    rules.push({ field: field as SegmentField, op: op as SegmentOp, values: kind === "boolean" ? [] : vals });
    if (rules.length >= SEGMENT_LIMITS.rules) break;
  }
  return { version: 1, match: v.match === "any" ? "any" : "all", rules };
}

/** Teilt eine Texteingabe („90, 91 8“) in einzelne Werte. */
export const splitValues = (s: string): string[] =>
  s
    .split(/[,;\n]+/)
    .map((x) => x.trim())
    .filter(Boolean);
