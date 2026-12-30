/**
 * Registrierungsbestätigungen des Marktstammdatenregisters (PDF): auslesen, Kontakt finden, Anlage verknüpfen.
 *
 * Zuordnung, in dieser Reihenfolge:
 *  1. vorgegebener Kontakt (Upload im Kontaktfenster)
 *  2. Einheit ist schon mit einem Kontakt verknüpft
 *  3. Betreibernummer (ABR) ist schon einem Kontakt zugeordnet (Betreiber-Import oder frühere Bestätigung)
 *  4. Kontakte derselben PLZ: voller Name UND gleiche Straße + Hausnummer → automatisch;
 *     sonst Kandidaten zur Prüfung (das Team bestätigt).
 * Die PDF wird nicht gespeichert.
 */
import { operatorNameMatch, parseRegistration, type MastrRegistration, type PdfTextItem } from "@pv/shared";
import { houseKey, linkPlantFromDocument, splitStreet, streetKey, type PvUnit, type StorageUnit } from "./plants.js";

export const MAX_PDF_BYTES = 5 * 1024 * 1024;
const MAX_PAGES = 4;
const MAX_CANDIDATES = 5;

export type RegistrationStatus = "linked" | "review" | "none" | "ignored";
export type RegistrationSource = "upload" | "contact" | "photovate" | "whatsapp";

/** Textstücke mit Position aus den ersten Seiten der PDF. Wirft bei kaputten/verschlüsselten Dateien. */
export async function pdfTextItems(bytes: Uint8Array): Promise<PdfTextItem[]> {
  // Erst bei Bedarf laden (große Bibliothek, sonst bei jedem Worker-Start ausgewertet).
  const { getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(bytes);
  const items: PdfTextItem[] = [];
  try {
    for (let n = 1; n <= Math.min(pdf.numPages, MAX_PAGES); n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      for (const it of content.items) {
        if (!("str" in it) || !it.str) continue;
        items.push({ page: n, x: it.transform[4] as number, y: it.transform[5] as number, str: it.str });
      }
    }
  } finally {
    await pdf.cleanup();
  }
  return items;
}

interface Candidate {
  id: string;
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  street: string | null;
}

const sameAddress = (a: string | null, b: string | null) => {
  const x = splitStreet(a);
  const y = splitStreet(b);
  return !!x && !!y && streetKey(x.street) === streetKey(y.street) && houseKey(x.house) === houseKey(y.house);
};

/** Kontakt zur Bestätigung suchen (ohne vorgegebenen Kontakt). */
export async function findContact(
  db: D1Database,
  reg: MastrRegistration,
): Promise<{ contactId: string | null; reason: string | null; candidates: string[] }> {
  const plant = await db
    .prepare(`SELECT contact_id FROM contact_plants WHERE mastr_nr = ? AND status = 'linked' ORDER BY updated_at DESC LIMIT 1`)
    .bind(reg.see)
    .first<{ contact_id: string }>();
  if (plant) return { contactId: plant.contact_id, reason: "plant", candidates: [] };
  if (reg.abr) {
    const op = await db
      .prepare(`SELECT contact_id FROM mastr_operators WHERE abr = ? AND match_status = 'linked' AND contact_id IS NOT NULL`)
      .bind(reg.abr)
      .first<{ contact_id: string }>();
    if (op) return { contactId: op.contact_id, reason: "operator", candidates: [] };
  }
  if (!reg.plz || !reg.operatorName) return { contactId: null, reason: null, candidates: [] };
  const rows = await db
    .prepare(`SELECT id, first_name, last_name, company, street FROM contacts WHERE postal_code = ? AND crm_deleted_at IS NULL LIMIT 2000`)
    .bind(reg.plz)
    .all<Candidate>();
  const full: Candidate[] = [];
  const last: Candidate[] = [];
  for (const c of rows.results) {
    const m = operatorNameMatch(reg.operatorName, c);
    if (m === "full") full.push(c);
    else if (m === "lastname") last.push(c);
  }
  const fullAtAddress = full.filter((c) => sameAddress(c.street, reg.street));
  if (fullAtAddress.length === 1) return { contactId: fullAtAddress[0]!.id, reason: "name_address", candidates: [] };
  // Reihenfolge der Kandidaten: voller Name an der Anschrift, voller Name, Nachname an der Anschrift, Nachname.
  const ranked = [...fullAtAddress, ...full, ...last.filter((c) => sameAddress(c.street, reg.street)), ...last];
  return { contactId: null, reason: null, candidates: [...new Set(ranked.map((c) => c.id))].slice(0, MAX_CANDIDATES) };
}

function unitOf(reg: MastrRegistration): PvUnit | StorageUnit {
  const s = reg.status === "In Planung" ? "p" : reg.status === "Vorübergehend stillgelegt" ? "v" : "b";
  const base = { n: reg.see, s, ...(reg.commissioned ? { d: reg.commissioned } : {}), ...(reg.abr ? { b: reg.abr } : {}) } as const;
  return reg.kind === "pv"
    ? ({ ...base, ...(reg.kw !== null ? { kwp: reg.kw } : {}) } as PvUnit)
    : ({ ...base, ...(reg.kw !== null ? { kw: reg.kw } : {}), ...(reg.kwh !== null ? { kwh: reg.kwh } : {}) } as StorageUnit);
}

/** Anlage verknüpfen und den Betreiber für künftige Bestätigungen merken. */
export async function linkRegistration(
  db: D1Database,
  assets: Fetcher | undefined,
  reg: MastrRegistration,
  contactId: string,
  reason: string,
  by: string,
  now = new Date().toISOString(),
): Promise<"register" | "document" | "unknown_kind"> {
  const plant = await linkPlantFromDocument(db, assets, contactId, reg.kind, reg.plz, unitOf(reg), reg.registeredAt ?? now.slice(0, 10), by, now);
  if (reg.abr && reg.operatorName) {
    // Neu anlegen bzw. offene Zeile übernehmen; eine bestehende Zuordnung zu einem anderen Kontakt bleibt unangetastet.
    await db
      .prepare(
        `INSERT INTO mastr_operators (abr, name, plz, city, register_status, contact_id, match_status, match_quality, candidates, plants_linked, imported_at, updated_at, updated_by)
         VALUES (?, ?, ?, ?, NULL, ?, 'linked', 'registration', '[]', NULL, ?, ?, ?)
         ON CONFLICT (abr) DO UPDATE SET contact_id = excluded.contact_id, match_status = 'linked', candidates = '[]', updated_at = excluded.updated_at,
           updated_by = excluded.updated_by
         WHERE mastr_operators.match_status NOT IN ('linked', 'ignored') OR mastr_operators.contact_id IS NULL`,
      )
      .bind(reg.abr, reg.operatorName, reg.plz, reg.city, contactId, now, now, by)
      .run();
  }
  await db
    .prepare(`UPDATE mastr_registrations SET status = 'linked', contact_id = ?, match_reason = ?, candidates = '[]', updated_at = ?, updated_by = ? WHERE see = ?`)
    .bind(contactId, reason, now, by, reg.see)
    .run();
  return plant;
}

export interface RegistrationResult {
  registration: MastrRegistration;
  status: RegistrationStatus;
  contactId: string | null;
  reason: string | null;
  candidates: string[];
  plant: "register" | "document" | "unknown_kind" | null;
  /** schon früher hochgeladen */
  known: boolean;
}

/** Ausgelesene Bestätigung speichern und – wenn eindeutig – zuordnen. */
export async function processRegistration(
  db: D1Database,
  assets: Fetcher | undefined,
  reg: MastrRegistration,
  opts: { by: string; source: RegistrationSource; contactId?: string; reason?: string; photovateDmsId?: string },
  now = new Date().toISOString(),
): Promise<RegistrationResult> {
  const prev = await db
    .prepare(`SELECT status, contact_id FROM mastr_registrations WHERE see = ?`)
    .bind(reg.see)
    .first<{ status: RegistrationStatus; contact_id: string | null }>();
  const data = {
    operatorType: reg.operatorType,
    status: reg.status,
    displayName: reg.displayName,
    commissioned: reg.commissioned,
    registeredAt: reg.registeredAt,
    kw: reg.kw,
    kwh: reg.kwh,
    inverterKw: reg.inverterKw,
    gridOperator: reg.gridOperator,
    extra: reg.extra,
  };
  await db
    .prepare(
      `INSERT INTO mastr_registrations (see, abr, kind, operator_name, street, plz, city, data, status, contact_id, match_reason, candidates, source, photovate_dms_id,
         created_at, created_by, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'none', NULL, NULL, '[]', ?, ?, ?, ?, ?, ?)
       ON CONFLICT (see) DO UPDATE SET abr = excluded.abr, kind = excluded.kind, operator_name = excluded.operator_name, street = excluded.street,
         plz = excluded.plz, city = excluded.city, data = excluded.data, photovate_dms_id = coalesce(excluded.photovate_dms_id, mastr_registrations.photovate_dms_id),
         updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .bind(reg.see, reg.abr, reg.kind, reg.operatorName, reg.street, reg.plz, reg.city, JSON.stringify(data), opts.source, opts.photovateDmsId ?? null, now, opts.by, now, opts.by)
    .run();

  let target: { contactId: string | null; reason: string | null; candidates: string[] };
  if (opts.contactId) target = { contactId: opts.contactId, reason: opts.reason ?? "manual", candidates: [] };
  else if (prev?.status === "linked" && prev.contact_id) target = { contactId: prev.contact_id, reason: "plant", candidates: [] };
  else if (prev?.status === "ignored") {
    return { registration: reg, status: "ignored", contactId: null, reason: null, candidates: [], plant: null, known: true };
  } else target = await findContact(db, reg);

  if (target.contactId) {
    const plant = await linkRegistration(db, assets, reg, target.contactId, target.reason ?? "manual", opts.by, now);
    return { registration: reg, status: "linked", contactId: target.contactId, reason: target.reason, candidates: [], plant, known: !!prev };
  }
  const status: RegistrationStatus = target.candidates.length ? "review" : "none";
  await db
    .prepare(`UPDATE mastr_registrations SET status = ?, contact_id = NULL, match_reason = NULL, candidates = ? WHERE see = ?`)
    .bind(status, JSON.stringify(target.candidates), reg.see)
    .run();
  return { registration: reg, status, contactId: null, reason: null, candidates: target.candidates, plant: null, known: !!prev };
}

interface RegistrationRow {
  see: string;
  abr: string | null;
  kind: string | null;
  operator_name: string | null;
  street: string | null;
  plz: string | null;
  city: string | null;
  data: string;
  status: RegistrationStatus;
  contact_id: string | null;
  match_reason: string | null;
  candidates: string;
  source: RegistrationSource;
  created_at: string;
  created_by: string;
  updated_at: string;
}

/** Gespeicherte Zeile wieder als ausgelesene Bestätigung (für die Zuordnung von Hand). */
export function registrationFromRow(r: RegistrationRow): MastrRegistration {
  let d: Partial<MastrRegistration> = {};
  try {
    d = JSON.parse(r.data) as Partial<MastrRegistration>;
  } catch {
    d = {};
  }
  return {
    see: r.see,
    kind: r.kind === "pv" || r.kind === "storage" ? r.kind : null,
    abr: r.abr,
    operatorName: r.operator_name,
    operatorType: d.operatorType ?? null,
    status: d.status ?? null,
    street: r.street,
    plz: r.plz,
    city: r.city,
    displayName: d.displayName ?? null,
    commissioned: d.commissioned ?? null,
    registeredAt: d.registeredAt ?? null,
    kw: d.kw ?? null,
    kwh: d.kwh ?? null,
    inverterKw: d.inverterKw ?? null,
    gridOperator: d.gridOperator ?? null,
    extra: d.extra ?? {},
  };
}

export async function loadRegistrationRow(db: D1Database, see: string): Promise<RegistrationRow | null> {
  return db.prepare(`SELECT * FROM mastr_registrations WHERE see = ?`).bind(see).first<RegistrationRow>();
}

export async function listRegistrations(db: D1Database, status: RegistrationStatus | "all") {
  const rows = await db
    .prepare(
      `SELECT r.*, c.first_name AS contact_first, c.last_name AS contact_last, c.company AS contact_company
       FROM mastr_registrations r LEFT JOIN contacts c ON c.id = r.contact_id
       ${status === "all" ? "" : "WHERE r.status = ?"} ORDER BY r.updated_at DESC LIMIT 300`,
    )
    .bind(...(status === "all" ? [] : [status]))
    .all<RegistrationRow & { contact_first: string | null; contact_last: string | null; contact_company: string | null }>();
  const counts = await db.prepare(`SELECT status, COUNT(*) AS n FROM mastr_registrations GROUP BY status`).all<{ status: RegistrationStatus; n: number }>();
  // Namen der Kandidaten
  const ids = [...new Set(rows.results.flatMap((r) => safeIds(r.candidates)))];
  const names = new Map<string, { id: string; name: string; street: string | null; city: string | null }>();
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const res = await db
      .prepare(`SELECT id, first_name, last_name, company, street, city FROM contacts WHERE id IN (${chunk.map(() => "?").join(",")})`)
      .bind(...chunk)
      .all<{ id: string; first_name: string | null; last_name: string | null; company: string | null; street: string | null; city: string | null }>();
    for (const c of res.results) names.set(c.id, { id: c.id, name: displayName(c.first_name, c.last_name, c.company), street: c.street, city: c.city });
  }
  return {
    counts: Object.fromEntries(counts.results.map((r) => [r.status, r.n])) as Partial<Record<RegistrationStatus, number>>,
    items: rows.results.map((r) => ({
      ...registrationFromRow(r),
      state: r.status,
      contact: r.contact_id ? { id: r.contact_id, name: displayName(r.contact_first, r.contact_last, r.contact_company) } : null,
      reason: r.match_reason,
      candidates: safeIds(r.candidates).map((id) => names.get(id)).filter((x): x is NonNullable<typeof x> => !!x),
      source: r.source,
      createdAt: r.created_at,
      createdBy: r.created_by,
      updatedAt: r.updated_at,
    })),
  };
}

function safeIds(raw: string): string[] {
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

const displayName = (first: string | null, last: string | null, company: string | null) =>
  [first, last].filter(Boolean).join(" ").trim() || company || "(ohne Namen)";
