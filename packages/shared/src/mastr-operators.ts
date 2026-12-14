/**
 * Marktakteure (Anlagenbetreiber) aus dem eigenen Zugang zum Marktstammdatenregister.
 * Export als CSV (Semikolon, UTF-8 mit BOM), Spalten:
 *   MaStR-Nr.;Marktakteur;Marktfunktion;Marktrollen;Marktakteursvertreter;Standort;Status
 * Standort = „PLZ Ort“. Verwendet werden nur Anlagenbetreiber (ABR…).
 */
import { parseCsv } from "./hubspot.js";

export const OPERATOR_NR_RE = /^ABR\d{9,15}$/;

export interface MastrOperatorRow {
  nr: string;
  name: string;
  plz: string | null;
  city: string | null;
  status: string | null;
}

export interface MastrOperatorParseResult {
  rows: MastrOperatorRow[];
  /** Zeilen ohne Betreibernummer (z. B. eigene Firma als „Sonstiger Marktakteur“) oder ohne Namen. */
  skipped: number;
  duplicates: number;
  error: "missing_columns" | "empty" | null;
}

const MAX_ROWS = 20000;

export function parseMastrOperatorsCsv(text: string): MastrOperatorParseResult {
  const table = parseCsv(text).filter((r) => r.some((f) => f.trim() !== ""));
  if (table.length < 1) return { rows: [], skipped: 0, duplicates: 0, error: "empty" };
  const head = table[0]!.map((h) => h.trim().toLowerCase());
  const col = (...names: string[]) => head.findIndex((h) => names.includes(h));
  const iNr = col("mastr-nr.", "mastr-nr", "mastr-nummer", "mastrnummer");
  const iName = col("marktakteur", "name");
  const iPlace = col("standort");
  const iStatus = col("status");
  if (iNr < 0 || iName < 0) return { rows: [], skipped: 0, duplicates: 0, error: "missing_columns" };
  const seen = new Set<string>();
  const rows: MastrOperatorRow[] = [];
  let skipped = 0;
  let duplicates = 0;
  for (const r of table.slice(1, MAX_ROWS + 1)) {
    const nr = (r[iNr] ?? "").trim().toUpperCase().replace(/\s+/g, "");
    const name = (r[iName] ?? "").trim().replace(/\s+/g, " ").slice(0, 200);
    if (!OPERATOR_NR_RE.test(nr) || !name) {
      skipped++;
      continue;
    }
    if (seen.has(nr)) {
      duplicates++;
      continue;
    }
    seen.add(nr);
    const place = iPlace >= 0 ? (r[iPlace] ?? "").trim() : "";
    const m = /^(\d{5})\s*(.*)$/.exec(place);
    rows.push({
      nr,
      name,
      plz: m ? m[1]! : null,
      city: (m ? m[2]! : place).trim().slice(0, 100) || null,
      status: iStatus >= 0 ? (r[iStatus] ?? "").trim().slice(0, 40) || null : null,
    });
  }
  return { rows, skipped, duplicates, error: null };
}

/** Namen vergleichbar machen: klein, Umlaute ausgeschrieben, Akzente weg, nur Wörter. */
export function nameTokens(s: string | null | undefined): string[] {
  const t = (s ?? "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "");
  return t.split(/[^a-z0-9]+/).filter(Boolean);
}

/**
 * Passt ein Kontakt zum Namen des Betreibers?
 * full = Vor- und Nachname kommen im Betreibernamen vor (Reihenfolge egal, auch „Eheleute …“) oder Firmenname gleich;
 * lastname = nur der Nachname passt (z. B. Ehepartner) → nur zur Prüfung.
 */
export function operatorNameMatch(
  operatorName: string,
  contact: { first_name: string | null; last_name: string | null; company: string | null },
): "full" | "lastname" | null {
  const op = new Set(nameTokens(operatorName));
  if (!op.size) return null;
  const first = nameTokens(contact.first_name);
  const last = nameTokens(contact.last_name);
  const company = nameTokens(contact.company);
  const all = (xs: string[]) => xs.length > 0 && xs.every((x) => op.has(x));
  if (all(first) && all(last)) return "full";
  if (company.length && company.length === op.size && all(company)) return "full";
  if (all(last)) return "lastname";
  return null;
}
