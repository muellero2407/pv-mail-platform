/**
 * Platzhalter für E-Mails (Newsletter, Automations-Mails, Benachrichtigungen, Photovate-Notizen/Aufgaben).
 *
 * Schreibweise: {{vorname}} oder mit Ersatztext {{vorname|liebe Leserin, lieber Leser}} – der Ersatztext
 * erscheint, wenn beim Kontakt kein Wert vorliegt. Unbekannte Namen bleiben unverändert stehen
 * ({{unsubscribe_url}} setzt der Versand selbst).
 *
 * Im HTML werden Kontaktdaten maskiert; der Ersatztext stammt aus dem Editor und ist dort bereits maskiert.
 */

/** Kontaktdaten, aus denen die Platzhalter gefüllt werden (Spaltennamen wie in der Datenbank). */
export interface PersonalData {
  email?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  /** Photovate: "male" | "female" (bei Kontakten nur bei uns leer). */
  salutation?: string | null;
  title?: string | null;
  company?: string | null;
  phone?: string | null;
  street?: string | null;
  postal_code?: string | null;
  city?: string | null;
  plant_kwp?: number | null;
  plant_storage_kwh?: number | null;
  plant_commissioned?: string | null;
  grid_operator?: string | null;
  geo_district?: string | null;
  distance_km?: number | null;
  drive_min?: number | null;
  /** Eigene Felder: {key: formatierter Wert}, jedes Feld enthalten (leer = ""). */
  custom?: Record<string, string>;
}

export type PlaceholderGroup = "Person" | "Kontakt & Anschrift" | "PV-Anlage" | "Region";

export interface PlaceholderDef {
  key: string;
  label: string;
  group: PlaceholderGroup;
  /** Beispielwert für Vorschau und Hilfe. */
  example: string;
  /** Hinweis, woher der Wert kommt bzw. wann er leer ist. */
  hint: string;
  /** Vorschlag für den Ersatztext beim Einfügen. */
  fallback?: string;
  value: (c: PersonalData) => string;
}

const t = (s: string | null | undefined) => (typeof s === "string" ? s.trim() : "");
const num = (n: number | null | undefined, digits = 1) =>
  typeof n === "number" && Number.isFinite(n) && n > 0 ? n.toLocaleString("de-DE", { maximumFractionDigits: digits }) : "";

const TITLES: Record<string, string> = { dr: "Dr.", "dr-med": "Dr. med.", "prof-dr": "Prof. Dr.", prof: "Prof." };
function title(c: PersonalData): string {
  const raw = t(c.title);
  return TITLES[raw.toLowerCase()] ?? raw;
}
function salutation(c: PersonalData): "Herr" | "Frau" | "" {
  const s = t(c.salutation).toLowerCase();
  return s === "male" ? "Herr" : s === "female" ? "Frau" : "";
}
const join = (...parts: string[]) => parts.filter(Boolean).join(" ");

/** YYYY-MM-DD → TT.MM.JJJJ */
function germanDate(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t(iso));
  return m ? `${m[3]}.${m[2]}.${m[1]}` : "";
}

export const PLACEHOLDERS: PlaceholderDef[] = [
  {
    key: "briefanrede",
    label: "Briefanrede (Sie)",
    group: "Person",
    example: "Sehr geehrte Frau Musterfrau",
    hint: "„Sehr geehrte Frau …“ / „Sehr geehrter Herr …“ mit Titel. Braucht Anrede (Photovate) und Nachnamen, sonst Ersatztext.",
    fallback: "Sehr geehrte Damen und Herren",
    value: (c) => {
      const a = salutation(c);
      const last = t(c.last_name);
      if (!a || !last) return "";
      return join(a === "Frau" ? "Sehr geehrte Frau" : "Sehr geehrter Herr", title(c), last);
    },
  },
  {
    key: "briefanrede_du",
    label: "Briefanrede (Du)",
    group: "Person",
    example: "Liebe Erika",
    hint: "„Liebe …“ / „Lieber …“ mit Vornamen. Braucht Anrede (Photovate) und Vornamen, sonst Ersatztext.",
    fallback: "Hallo",
    value: (c) => {
      const a = salutation(c);
      const first = t(c.first_name);
      if (!a || !first) return "";
      return `${a === "Frau" ? "Liebe" : "Lieber"} ${first}`;
    },
  },
  { key: "anrede", label: "Anrede", group: "Person", example: "Frau", hint: "„Herr“ oder „Frau“ – nur bei Photovate-Kontakten mit Anrede.", value: salutation },
  { key: "titel", label: "Titel", group: "Person", example: "Dr.", hint: "Akademischer Titel aus Photovate, meist leer.", value: title },
  { key: "vorname", label: "Vorname", group: "Person", example: "Erika", hint: "Vorname des Kontakts.", fallback: "liebe Leserin, lieber Leser", value: (c) => t(c.first_name) },
  { key: "nachname", label: "Nachname", group: "Person", example: "Musterfrau", hint: "Nachname des Kontakts.", value: (c) => t(c.last_name) },
  { key: "name", label: "Vollständiger Name", group: "Person", example: "Erika Musterfrau", hint: "Vorname und Nachname.", value: (c) => join(t(c.first_name), t(c.last_name)) },
  { key: "firma", label: "Firma", group: "Person", example: "Musterfrau Solar GmbH", hint: "Firmenname, bei Privatkunden meist leer.", value: (c) => t(c.company) },

  { key: "email", label: "E-Mail-Adresse", group: "Kontakt & Anschrift", example: "erika@example.de", hint: "Adresse, an die die Mail geht.", value: (c) => t(c.email) },
  { key: "telefon", label: "Telefon", group: "Kontakt & Anschrift", example: "+49 170 1234567", hint: "Telefonnummer im internationalen Format.", value: (c) => formatPhone(t(c.phone)) },
  { key: "strasse", label: "Straße und Hausnummer", group: "Kontakt & Anschrift", example: "Sonnenweg 1", hint: "Aus der Anschrift.", value: (c) => t(c.street) },
  { key: "plz", label: "PLZ", group: "Kontakt & Anschrift", example: "97631", hint: "Postleitzahl.", value: (c) => t(c.postal_code) },
  { key: "ort", label: "Ort", group: "Kontakt & Anschrift", example: "Bad Königshofen", hint: "Wohnort.", value: (c) => t(c.city) },
  {
    key: "anschrift",
    label: "Anschrift (eine Zeile)",
    group: "Kontakt & Anschrift",
    example: "Sonnenweg 1, 97631 Bad Königshofen",
    hint: "Straße, PLZ und Ort – fehlende Teile werden weggelassen.",
    value: (c) => [t(c.street), join(t(c.postal_code), t(c.city))].filter(Boolean).join(", "),
  },

  { key: "anlage_kwp", label: "Anlagengröße", group: "PV-Anlage", example: "9,8 kWp", hint: "Leistung der zugeordneten PV-Anlage(n) aus dem Marktstammdatenregister.", value: (c) => withUnit(num(c.plant_kwp, 2), "kWp") },
  { key: "speicher_kwh", label: "Speichergröße", group: "PV-Anlage", example: "10 kWh", hint: "Kapazität des zugeordneten Speichers; leer ohne Speicher.", value: (c) => withUnit(num(c.plant_storage_kwh, 1), "kWh") },
  { key: "inbetriebnahme", label: "Inbetriebnahme", group: "PV-Anlage", example: "15.06.2012", hint: "Inbetriebnahme der (ältesten) zugeordneten Anlage.", value: (c) => germanDate(c.plant_commissioned) },
  {
    key: "inbetriebnahme_jahr",
    label: "Jahr der Inbetriebnahme",
    group: "PV-Anlage",
    example: "2012",
    hint: "Nur das Jahr.",
    value: (c) => (/^\d{4}/.exec(t(c.plant_commissioned))?.[0] ?? ""),
  },
  {
    key: "anlage_jahre",
    label: "Jahre in Betrieb",
    group: "PV-Anlage",
    example: "5",
    hint: "Volle Jahre seit der Inbetriebnahme (am Jahrestag die neue Zahl), z. B. „Ihre Anlage ist {{anlage_jahre}} Jahre alt“.",
    value: (c) => {
      const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t(c.plant_commissioned));
      if (!m) return "";
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date());
      let years = Number(today.slice(0, 4)) - Number(m[1]);
      if (today.slice(5) < `${m[2]}-${m[3]}` && !(m[2] === "02" && m[3] === "29" && today.slice(5) === "02-28")) years--;
      return years >= 0 ? String(years) : "";
    },
  },
  {
    key: "eeg_ende",
    label: "Ende der EEG-Vergütung",
    group: "PV-Anlage",
    example: "31.12.2032",
    hint: "31.12. des 20. Jahres nach Inbetriebnahme.",
    value: (c) => {
      const y = /^\d{4}/.exec(t(c.plant_commissioned))?.[0];
      return y ? `31.12.${Number(y) + 20}` : "";
    },
  },

  { key: "netzbetreiber", label: "Netzbetreiber", group: "Region", example: "Bayernwerk Netz GmbH", hint: "Zugeordneter Netzbetreiber (Richtwert aus dem Register oder vom Team gesetzt).", value: (c) => t(c.grid_operator) },
  { key: "landkreis", label: "Landkreis", group: "Region", example: "Rhön-Grabfeld", hint: "Kreis aus der PLZ.", value: (c) => t(c.geo_district) },
  { key: "entfernung_km", label: "Entfernung (Luftlinie)", group: "Region", example: "12 km", hint: "Luftlinie zum Firmensitz.", value: (c) => withUnit(num(c.distance_km, 0), "km") },
  { key: "fahrzeit_min", label: "Fahrzeit", group: "Region", example: "18 Minuten", hint: "Fahrzeit zum Firmensitz (wenn berechnet).", value: (c) => withUnit(num(c.drive_min, 0), "Minuten") },
];

function withUnit(v: string, unit: string) {
  return v ? `${v} ${unit}` : "";
}

/** +4917012345678 → +49 170 12345678 (nur deutsche Mobil-/Festnetznummern grob gruppiert). */
function formatPhone(p: string): string {
  const m = /^\+49(1[5-7]\d)(\d+)$/.exec(p);
  return m ? `+49 ${m[1]} ${m[2]}` : p;
}

const BY_KEY = new Map(PLACEHOLDERS.map((p) => [p.key, p]));
export const PLACEHOLDER_KEYS = PLACEHOLDERS.map((p) => p.key);

/** {{name}} bzw. {{name|Ersatz}} – Name aus Buchstaben, Ziffern, Unterstrich. */
export const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\|([^{}]{0,200}))?\}\}/g;

/** Interne Platzhalter, die der Versand selbst setzt (nicht in der Liste, keine Warnung). */
const SYSTEM_KEYS = new Set(["unsubscribe_url", "survey_url"]);

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

export function placeholderValue(key: string, data: PersonalData): string | null {
  const k = key.toLowerCase();
  const def = BY_KEY.get(k);
  if (def) return def.value(data);
  const own = data.custom?.[k];
  return typeof own === "string" ? own.trim() : null;
}

/** Ersetzt alle bekannten Platzhalter. */
export function personalize(template: string, data: PersonalData, mode: "html" | "text"): string {
  return template.replace(PLACEHOLDER_RE, (all, name: string, fallback: string | undefined) => {
    const v = placeholderValue(name, data);
    if (v === null) return all;
    if (v) return mode === "html" ? escapeHtml(v) : v;
    return (fallback ?? "").trim();
  });
}

/** Beispieldaten für Vorschau. */
export const EXAMPLE_PERSON: PersonalData = {
  email: "erika@example.de",
  first_name: "Erika",
  last_name: "Musterfrau",
  salutation: "female",
  title: "",
  company: "",
  phone: "+4917012345678",
  street: "Sonnenweg 1",
  postal_code: "97631",
  city: "Bad Königshofen",
  plant_kwp: 9.8,
  plant_storage_kwh: 10,
  plant_commissioned: "2012-06-15",
  grid_operator: "Bayernwerk Netz GmbH",
  geo_district: "Rhön-Grabfeld",
  distance_km: 12,
  drive_min: 18,
};

/** Namen in {{…}}, die es nicht gibt (Tippfehler) – für Hinweise im Editor. */
export function unknownPlaceholders(text: string, customKeys: string[] = []): string[] {
  const out = new Set<string>();
  const own = new Set(customKeys);
  for (const m of text.matchAll(PLACEHOLDER_RE)) {
    const k = m[1]!.toLowerCase();
    if (!BY_KEY.has(k) && !SYSTEM_KEYS.has(k) && !own.has(k)) out.add(m[1]!);
  }
  return [...out];
}

/** Schreibweise zum Einfügen. */
export function placeholderToken(def: PlaceholderDef, withFallback = true): string {
  return withFallback && def.fallback ? `{{${def.key}|${def.fallback}}}` : `{{${def.key}}}`;
}
