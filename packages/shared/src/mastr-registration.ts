/**
 * Registrierungsbestätigung des Marktstammdatenregisters (PDF der Bundesnetzagentur) auslesen.
 * Seite 2 enthält eine Tabelle: Bezeichnung rechtsbündig links, Wert links ausgerichtet rechts daneben;
 * Bezeichnungen und Werte können über mehrere Zeilen gehen. Eingabe sind die Textstücke mit Position (PDF-Koordinaten,
 * y wächst nach oben) – so ist die Auswertung unabhängig von der PDF-Bibliothek und testbar.
 */
export interface PdfTextItem {
  page: number;
  x: number;
  y: number;
  str: string;
}

export type RegistrationKind = "pv" | "storage";

export interface MastrRegistration {
  see: string;
  kind: RegistrationKind | null;
  abr: string | null;
  operatorName: string | null;
  /** z. B. „Natürliche Person“ */
  operatorType: string | null;
  status: string | null;
  street: string | null;
  plz: string | null;
  city: string | null;
  displayName: string | null;
  /** YYYY-MM-DD */
  commissioned: string | null;
  registeredAt: string | null;
  /** Bruttoleistung bzw. maximale Entladeleistung (kW) */
  kw: number | null;
  /** Speicher: nutzbare Kapazität */
  kwh: number | null;
  inverterKw: number | null;
  gridOperator: string | null;
  /** Nicht zugeordnete Angaben (Bezeichnung → Wert), zur Anzeige. */
  extra: Record<string, string>;
}

const SEE_RE = /\bSEE\d{9,15}\b/;
const ABR_RE = /\bABR\d{9,15}\b/;
const OPERATOR_TYPES = ["Natürliche Person", "Juristische Person", "Personengesellschaft", "Organisation"];

export function germanNumber(s: string | null | undefined): number | null {
  const m = /-?\d{1,3}(?:\.\d{3})*(?:,\d+)?|-?\d+(?:,\d+)?/.exec(s ?? "");
  if (!m) return null;
  const n = Number(m[0].replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

export function germanDate(s: string | null | undefined): string | null {
  const m = /(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(s ?? "");
  if (!m) return null;
  const iso = `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();
const labelKey = (s: string) => norm(s).replace(/:$/, "").toLowerCase();

/** Liefert null, wenn das Dokument keine Registrierungsbestätigung mit SEE-Nummer ist. */
export function parseRegistration(items: PdfTextItem[]): MastrRegistration | null {
  const all = items.filter((i) => i.str.trim());
  const fullText = all.map((i) => i.str).join("\n");
  if (!/Marktstammdatenregister|MaStR/.test(fullText)) return null;

  // Tabelle: beginnt bei der Zeile „MaStR-Nr. …“, deren Wert die SEE-Nummer ist.
  const head = all.find((i) => /^MaStR-Nr\./i.test(i.str.trim()));
  const seeItem = head ? all.find((i) => i.page === head.page && Math.abs(i.y - head.y) < 3 && SEE_RE.test(i.str) && i.x > head.x) : undefined;
  const rows = new Map<string, string[]>();
  if (head && seeItem) {
    const page = all.filter((i) => i.page === head.page);
    const valueX = seeItem.x - 3;
    // Ende der Tabelle: erste Zeile unterhalb, die links beginnt und keinen Doppelpunkt-Bezeichner hat (Hinweistext).
    const below = page.filter((i) => i.y <= head.y + 2).sort((a, b) => b.y - a.y || a.x - b.x);
    const labels: { key: string; y: number }[] = [];
    let open: { text: string; y: number } | null = null;
    let endY = -Infinity;
    for (const it of below) {
      if (it.x >= valueX) continue;
      const t = norm(it.str);
      if (/^Beachten Sie|^Dieses Schreiben/.test(t)) {
        endY = it.y;
        break;
      }
      if (open) {
        open.text += ` ${t}`;
      } else {
        open = { text: t, y: it.y };
      }
      if (t.endsWith(":")) {
        labels.push({ key: labelKey(open.text), y: open.y });
        open = null;
      }
    }
    for (const v of below) {
      if (v.x < valueX || v.y <= endY) continue;
      // Wert gehört zur nächsten Bezeichnung auf gleicher Höhe oder darüber.
      const owner = labels.filter((l) => l.y >= v.y - 2).sort((a, b) => a.y - b.y)[0];
      if (!owner) continue;
      rows.set(owner.key, [...(rows.get(owner.key) ?? []), norm(v.str)]);
    }
  }

  const see = (seeItem && SEE_RE.exec(seeItem.str)?.[0]) || SEE_RE.exec(fullText)?.[0];
  if (!see) return null;

  const reg: MastrRegistration = {
    see,
    kind: /Batteriespeicher|Speicher-Einheit|Stromspeicher/i.test(fullText) ? "storage" : /Solar|Photovoltaik/i.test(fullText) ? "pv" : null,
    abr: null,
    operatorName: null,
    operatorType: null,
    status: null,
    street: null,
    plz: null,
    city: null,
    displayName: null,
    commissioned: null,
    registeredAt: null,
    kw: null,
    kwh: null,
    inverterKw: null,
    gridOperator: null,
    extra: {},
  };
  for (const [key, values] of rows) {
    const joined = values.join(" ");
    if (key.startsWith("mastr-nr")) continue;
    if (key === "betreiber" || key === "anlagenbetreiber") {
      reg.abr = ABR_RE.exec(joined)?.[0] ?? null;
      let name = norm(joined.replace(/\(?\s*ABR\d+\s*\)?/, ""));
      const type = OPERATOR_TYPES.find((t) => name.startsWith(t));
      if (type) {
        reg.operatorType = type;
        name = name.slice(type.length).trim();
      }
      reg.operatorName = name || null;
    } else if (key === "betriebsstatus") reg.status = joined;
    else if (key === "standort") {
      const plzIdx = values.findIndex((x) => /^\d{5}\s/.test(x));
      if (plzIdx >= 0) {
        reg.plz = values[plzIdx]!.slice(0, 5);
        reg.city = values[plzIdx]!.slice(5).trim() || null;
        reg.street = values.slice(0, plzIdx).join(" ") || null;
      } else reg.street = joined;
    } else if (key.startsWith("anzeigename")) reg.displayName = joined;
    else if (key.includes("inbetriebnahmedatum")) reg.commissioned = germanDate(joined);
    else if (key.includes("registrierungsdatum")) reg.registeredAt = germanDate(joined);
    else if (key.includes("speicherkapazität")) reg.kwh = germanNumber(joined);
    else if (key.includes("wechselrichterleistung")) reg.inverterKw = germanNumber(joined);
    else if (key.includes("bruttoleistung") || key.includes("entladeleistung")) reg.kw = germanNumber(joined);
    else if (key.includes("netzbetreiber")) reg.gridOperator = joined;
    else reg.extra[key] = joined;
  }
  // Ersatz: Betreibernummer aus dem Geschäftszeichen bzw. den Metadaten von Seite 1.
  reg.abr ??= ABR_RE.exec(fullText)?.[0] ?? null;
  return reg;
}
