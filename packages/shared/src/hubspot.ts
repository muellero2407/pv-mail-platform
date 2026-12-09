import { isValidEmail, normalizeEmail } from "./channels.js";

/**
 * HubSpot-Kontaktexport (CSV, englische Spaltennamen) → schlanke Import-Datensätze.
 *
 * Läuft im Browser: Die Datei wird dort gelesen, und nur die hier aufgeführten Felder
 * gehen an den Worker (Datensparsamkeit, und der Worker-Free-Tarif hat nur ~10 ms CPU).
 */

/** HubSpot-Werte von „Marketing email confirmation status“. Nur USER_CLICKED ist ein DOI-Nachweis. */
export const HUBSPOT_DOI_CONFIRMED = "User clicked confirmation";
/** Nur in HubSpot als bestätigt markiert – zählt nur mit einem dokumentierten Nachweis außerhalb von HubSpot. */
export const HUBSPOT_MARKED_CONFIRMED = "Customer marked confirmed";

export interface HubspotRow {
  /** Zeilennummer in der Datei (1 = erste Datenzeile), für Rückmeldungen. */
  line: number;
  hubspotId: string | null;
  email: string | null;
  additionalEmails: string[];
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  phone: string | null;
  mobile: string | null;
  street: string | null;
  postalCode: string | null;
  city: string | null;
  /** YYYY-MM-DD */
  birthDate: string | null;
  confirmationStatus: string | null;
  unsubscribedAll: boolean;
  optedOutMarketing: boolean;
  hardBounce: boolean;
  quarantined: boolean;
  invalidEmail: boolean;
  legalBasis: string | null;
  firstConversion: string | null;
  firstConversionDate: string | null;
  createDate: string | null;
  recordSource: string | null;
}

/** Spaltennamen im HubSpot-Export. */
export const HUBSPOT_COLUMNS = {
  hubspotId: "Record ID",
  email: "Email",
  additionalEmails: "Additional email addresses",
  firstName: "First Name",
  lastName: "Last Name",
  company: "Company Name",
  phone: "Phone Number",
  mobile: "Mobile Phone Number",
  street: "Street Address",
  postalCode: "Postal Code",
  city: "City",
  birthDate: "Date of birth",
  confirmationStatus: "Marketing email confirmation status",
  unsubscribedAll: "Unsubscribed from all email",
  optedOutMarketing: "Opted out of email: Marketing Information",
  hardBounceReason: "Email hard bounce reason",
  quarantined: "Email Address Quarantined",
  quarantineReason: "Email address quarantine reason",
  autoQuarantineReason: "Email address automated quarantine reason",
  invalidEmail: "Invalid email address",
  legalBasis: "Legal basis for processing contact's data",
  firstConversion: "First Conversion",
  firstConversionDate: "First Conversion Date",
  createDate: "Create Date",
  recordSource: "Record source",
} as const;

/** Ohne diese Spalten ist kein sicherer Import möglich. */
export const HUBSPOT_REQUIRED_COLUMNS = [
  HUBSPOT_COLUMNS.email,
  HUBSPOT_COLUMNS.confirmationStatus,
  HUBSPOT_COLUMNS.unsubscribedAll,
  HUBSPOT_COLUMNS.optedOutMarketing,
] as const;

export interface HubspotParseResult {
  rows: HubspotRow[];
  missingColumns: string[];
  /** Zeilen ohne gültige E-Mail (werden nicht übertragen). */
  invalid: { line: number; reason: "no_email" | "invalid_email" }[];
  /** Weitere Zeilen mit bereits vorkommender E-Mail (erste gewinnt). */
  duplicates: { line: number; email: string }[];
  /** Anzahl Datenzeilen insgesamt. */
  total: number;
}

export function parseHubspotCsv(text: string): HubspotParseResult {
  const records = parseCsv(text);
  const header = (records.shift() ?? []).map((h) => h.trim());
  const index = new Map(header.map((h, i) => [h, i] as const));
  const missingColumns = HUBSPOT_REQUIRED_COLUMNS.filter((c) => !index.has(c));
  const result: HubspotParseResult = { rows: [], missingColumns: [...missingColumns], invalid: [], duplicates: [], total: 0 };
  if (missingColumns.length) return result;

  const get = (rec: string[], col: string): string | null => {
    const i = index.get(col);
    const v = i === undefined ? undefined : rec[i]?.trim();
    return v ? v : null;
  };
  const seen = new Set<string>();

  records.forEach((rec, i) => {
    if (rec.length === 1 && rec[0]!.trim() === "") return; // Leerzeile
    const line = i + 1;
    result.total++;
    const rawEmail = get(rec, HUBSPOT_COLUMNS.email);
    if (!rawEmail) return void result.invalid.push({ line, reason: "no_email" });
    if (!isValidEmail(rawEmail)) return void result.invalid.push({ line, reason: "invalid_email" });
    const email = normalizeEmail(rawEmail);
    if (seen.has(email)) return void result.duplicates.push({ line, email });
    seen.add(email);

    const C = HUBSPOT_COLUMNS;
    result.rows.push({
      line,
      hubspotId: get(rec, C.hubspotId),
      email,
      additionalEmails: splitEmails(get(rec, C.additionalEmails)).filter((e) => e !== email),
      firstName: get(rec, C.firstName),
      lastName: get(rec, C.lastName),
      company: get(rec, C.company),
      phone: get(rec, C.phone),
      mobile: get(rec, C.mobile),
      street: get(rec, C.street),
      postalCode: get(rec, C.postalCode),
      city: get(rec, C.city),
      birthDate: parseDate(get(rec, C.birthDate)),
      confirmationStatus: get(rec, C.confirmationStatus),
      unsubscribedAll: parseBool(get(rec, C.unsubscribedAll)),
      optedOutMarketing: parseBool(get(rec, C.optedOutMarketing)),
      hardBounce: !!get(rec, C.hardBounceReason),
      quarantined: parseBool(get(rec, C.quarantined)) || !!get(rec, C.quarantineReason) || !!get(rec, C.autoQuarantineReason),
      invalidEmail: parseBool(get(rec, C.invalidEmail)),
      legalBasis: get(rec, C.legalBasis),
      firstConversion: get(rec, C.firstConversion),
      firstConversionDate: get(rec, C.firstConversionDate),
      createDate: get(rec, C.createDate),
      recordSource: get(rec, C.recordSource),
    });
  });
  return result;
}

/** HubSpot-Ja/Nein: „true“, „Yes“, „Ja“, „1“ … */
export function parseBool(v: string | null): boolean {
  return !!v && /^(true|yes|ja|wahr|1)$/i.test(v.trim());
}

/** „22.10.1955“, „1955-10-22“ oder „10/22/1955“ → „1955-10-22“; sonst null. */
export function parseDate(v: string | null): string | null {
  if (!v) return null;
  const s = v.trim();
  let y: number, m: number, d: number;
  let match: RegExpMatchArray | null;
  if ((match = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) [y, m, d] = [+match[1]!, +match[2]!, +match[3]!];
  else if ((match = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/))) [d, m, y] = [+match[1]!, +match[2]!, +match[3]!];
  else if ((match = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) [m, d, y] = [+match[1]!, +match[2]!, +match[3]!];
  else return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  if (y < 1900 || date.getTime() > Date.now()) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function splitEmails(v: string | null): string[] {
  if (!v) return [];
  return [...new Set(v.split(/[;,\s]+/).filter((e) => e && isValidEmail(e)).map(normalizeEmail))];
}

/**
 * CSV nach RFC 4180 (Anführungszeichen, Zeilenumbrüche in Feldern, BOM).
 * Trennzeichen wird aus der Kopfzeile erkannt (Komma oder Semikolon).
 */
export function parseCsv(text: string): string[][] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const firstLine = text.slice(0, text.search(/\r?\n/) === -1 ? text.length : text.search(/\r?\n/));
  const delimiter = count(firstLine, ";") > count(firstLine, ",") ? ";" : ",";

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function count(s: string, ch: string): number {
  let n = 0;
  for (const c of s) if (c === ch) n++;
  return n;
}
