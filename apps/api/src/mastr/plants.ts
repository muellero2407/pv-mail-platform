/**
 * PV-Anlagen und Speicher aus dem Marktstammdatenregister (Bundesnetzagentur, DL-DE BY 2.0).
 * Die Anlagen liegen je PLZ als Dateien in den Admin-Assets (/data/mastr/<plz>.json, <plz>.a.json = nur mit
 * veröffentlichter Anschrift). Private Kleinanlagen haben im Register keine Anschrift → nur über die MaStR-Nummer
 * (vom Team eingetragen) zuordenbar. Keine Zuordnung über Umwege (z. B. PLZ + Datum) – bewusst nicht gebaut.
 */

export const MASTR_ATTRIBUTION =
  "Anlagendaten: Marktstammdatenregister der Bundesnetzagentur (www.marktstammdatenregister.de), Datenlizenz Deutschland – Namensnennung – Version 2.0";

export interface PvUnit {
  n: string;
  s: "b" | "p" | "v";
  d?: string;
  kwp?: number;
  kw?: number;
  mod?: number;
  art?: string;
  ein?: string;
  ori?: string;
  sp?: 1;
  str?: string;
  hnr?: string;
  ort?: string;
}

export interface StorageUnit {
  n: string;
  s: "b" | "p" | "v";
  d?: string;
  kw?: number;
  kwh?: number;
  tech?: string;
  kop?: string;
  pv?: string;
  str?: string;
  hnr?: string;
  ort?: string;
}

export interface Shard {
  asOf: string;
  plz: string;
  pv: PvUnit[];
  sp: StorageUnit[];
}

export type PlantKind = "pv" | "storage";
export type PlantStatus = "linked" | "suggested" | "rejected";

export const MASTR_NR = /^SEE\d{9,15}$/;

/** Lädt die Anlagen einer PLZ aus den Assets. null = PLZ nicht im Datenbestand (außerhalb des Umkreises). */
export async function loadShard(assets: Fetcher | undefined, plz: string, addressOnly = false): Promise<Shard | null> {
  if (!assets || !/^\d{5}$/.test(plz)) return null;
  const res = await assets.fetch(`https://assets.invalid/data/mastr/${plz}${addressOnly ? ".a" : ""}.json`);
  // Unbekannte Dateien liefern die Admin-Seite (SPA) → nur echtes JSON zählt.
  if (!res.ok || !(res.headers.get("content-type") ?? "").includes("json")) return null;
  try {
    const s = (await res.json()) as Shard;
    return Array.isArray(s.pv) && Array.isArray(s.sp) ? s : null;
  } catch {
    return null;
  }
}

/** Straßennamen vergleichbar machen („Hauptstraße“ = „Hauptstr.“). */
export function streetKey(s: string | null | undefined): string {
  return (s ?? "")
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .replace(/(strasse|str\.?)(?=\s|$|-)/g, "str")
    .replace(/[^a-z0-9]+/g, "");
}

export function houseKey(s: string | null | undefined): string {
  return (s ?? "").toLowerCase().replace(/[^0-9a-z]+/g, "");
}

/** Trennt „Hauptstraße 12a“ in Straße und Hausnummer (Photovate liefert oft beides in einem Feld). */
export function splitStreet(street: string | null | undefined): { street: string; house: string } | null {
  const m = /^(.*?\D)\s*(\d+\s*[a-zA-Z]?(?:\s*[-/]\s*\d+\s*[a-zA-Z]?)?)\s*$/.exec((street ?? "").trim());
  if (!m || streetKey(m[1]).length < 3) return null;
  return { street: m[1]!.trim(), house: m[2]!.replace(/\s+/g, "") };
}

export function findUnit(shard: Shard, nr: string): { kind: PlantKind; unit: PvUnit | StorageUnit } | null {
  const pv = shard.pv.find((u) => u.n === nr);
  if (pv) return { kind: "pv", unit: pv };
  const sp = shard.sp.find((u) => u.n === nr);
  return sp ? { kind: "storage", unit: sp } : null;
}

/** Anlagen mit veröffentlichter Anschrift an genau dieser Straße + Hausnummer. */
export function addressMatches(shard: Shard, street: string, house: string): { kind: PlantKind; unit: PvUnit | StorageUnit }[] {
  const sk = streetKey(street);
  const hk = houseKey(house);
  if (!sk || !hk) return [];
  const same = (u: { str?: string; hnr?: string }) => !!u.str && streetKey(u.str) === sk && houseKey(u.hnr) === hk;
  return [...shard.pv.filter(same).map((unit) => ({ kind: "pv" as const, unit })), ...shard.sp.filter(same).map((unit) => ({ kind: "storage" as const, unit }))];
}

/** Ohne Anschrift speichern: die Verknüpfung braucht nur technische Angaben. */
function technical(unit: PvUnit | StorageUnit): Record<string, unknown> {
  const { str: _s, hnr: _h, ...rest } = unit;
  return rest;
}

export interface PlantRow {
  mastr_nr: string;
  kind: PlantKind;
  plz: string;
  status: PlantStatus;
  source: "manual" | "address";
  data: string;
  data_as_of: string | null;
  updated_at: string;
  updated_by: string;
}

/** Zusammenfassung der bestätigten Anlagen am Kontakt (Zielgruppen, Bedingungen). */
export async function updatePlantSummary(db: D1Database, contactId: string): Promise<void> {
  const rows = await db
    .prepare(`SELECT kind, data FROM contact_plants WHERE contact_id = ? AND status = 'linked'`)
    .bind(contactId)
    .all<{ kind: PlantKind; data: string }>();
  let kwp = 0;
  let kwh = 0;
  let pv = 0;
  let storage = false;
  let first: string | null = null;
  for (const r of rows.results) {
    let d: PvUnit & StorageUnit;
    try {
      d = JSON.parse(r.data) as PvUnit & StorageUnit;
    } catch {
      continue;
    }
    if (d.s === "p") continue; // nur Anlagen in Betrieb/stillgelegt zählen
    if (r.kind === "pv") {
      pv++;
      kwp += d.kwp ?? 0;
      if (d.sp) storage = true;
      if (d.d && (!first || d.d < first)) first = d.d;
    } else {
      storage = true;
      kwh += d.kwh ?? 0;
    }
  }
  await db
    .prepare(`UPDATE contacts SET plant_kwp = ?, plant_storage_kwh = ?, plant_has_storage = ?, plant_commissioned = ? WHERE id = ?`)
    .bind(pv ? Math.round(kwp * 100) / 100 : null, kwh ? Math.round(kwh * 10) / 10 : null, pv || storage ? (storage ? 1 : 0) : null, first, contactId)
    .run();
}

function upsertPlant(db: D1Database, contactId: string, kind: PlantKind, plz: string, unit: PvUnit | StorageUnit, asOf: string, status: PlantStatus, source: "manual" | "address", by: string, now: string) {
  return db
    .prepare(
      `INSERT INTO contact_plants (contact_id, mastr_nr, kind, plz, status, source, data, data_as_of, created_at, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (contact_id, mastr_nr) DO UPDATE SET data = excluded.data, data_as_of = excluded.data_as_of, plz = excluded.plz,
         status = CASE WHEN contact_plants.status = 'rejected' AND excluded.source = 'address' THEN 'rejected'
                       WHEN contact_plants.status = 'linked' AND excluded.status = 'suggested' THEN 'linked' ELSE excluded.status END,
         updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .bind(contactId, unit.n, kind, plz, status, source, JSON.stringify(technical(unit)), asOf, now, now, by);
}

/** Anlage per MaStR-Nummer verknüpfen. Ein gemeinsam registrierter Speicher (bzw. dessen PV) kommt automatisch mit. */
export async function linkPlant(
  db: D1Database,
  assets: Fetcher | undefined,
  contactId: string,
  nr: string,
  plz: string,
  by: string,
  now = new Date().toISOString(),
): Promise<"ok" | "not_in_data" | "not_found"> {
  const shard = await loadShard(assets, plz);
  if (!shard) return "not_in_data";
  const hit = findUnit(shard, nr);
  if (!hit) return "not_found";
  const stmts = [upsertPlant(db, contactId, hit.kind, plz, hit.unit, shard.asOf, "linked", "manual", by, now)];
  if (hit.kind === "pv") {
    for (const s of shard.sp.filter((u) => u.pv === nr)) stmts.push(upsertPlant(db, contactId, "storage", plz, s, shard.asOf, "linked", "manual", by, now));
  } else {
    const pvNr = (hit.unit as StorageUnit).pv;
    const pv = pvNr ? shard.pv.find((u) => u.n === pvNr) : undefined;
    if (pv) stmts.push(upsertPlant(db, contactId, "pv", plz, pv, shard.asOf, "linked", "manual", by, now));
  }
  await db.batch(stmts);
  await updatePlantSummary(db, contactId);
  return "ok";
}

interface AddressContact {
  id: string;
  street: string | null;
  postal_code: string | null;
  country: string | null;
}

/**
 * Adressabgleich: nur gegen Anlagen, deren Anschrift das Register veröffentlicht. Treffer werden als Vorschlag
 * gespeichert (das Team bestätigt). Liefert die Zahl neuer Vorschläge; null = PLZ nicht im Datenbestand.
 */
export async function checkAddresses(db: D1Database, assets: Fetcher | undefined, plz: string, contacts: AddressContact[], now = new Date().toISOString()): Promise<number | null> {
  const shard = await loadShard(assets, plz, true);
  const stmts: D1PreparedStatement[] = [];
  let found = 0;
  for (const c of contacts) {
    const parts = splitStreet(c.street);
    if (shard && parts) {
      for (const m of addressMatches(shard, parts.street, parts.house)) {
        stmts.push(upsertPlant(db, c.id, m.kind, plz, m.unit, shard.asOf, "suggested", "address", "system", now));
        found++;
      }
    }
    stmts.push(db.prepare(`UPDATE contacts SET plant_checked_at = ? WHERE id = ?`).bind(shard?.asOf ?? now.slice(0, 10), c.id));
  }
  if (stmts.length) await db.batch(stmts);
  return shard ? found : null;
}

export interface MastrMeta {
  asOf: string;
  originPostalCode: string;
  radiusKm: number;
  shards: number;
  unitsWithAddress: number;
}

export async function loadMastrMeta(db: D1Database): Promise<MastrMeta | null> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = 'mastr_data'`).first<{ value: string }>();
  try {
    return row ? (JSON.parse(row.value) as MastrMeta) : null;
  } catch {
    return null;
  }
}

/** Nächste PLZ mit noch nicht abgeglichenen Kontakten (Straße vorhanden, Datenstand neuer als letzter Abgleich). */
export async function nextAddressBatch(db: D1Database, asOf: string, limit = 60): Promise<{ plz: string; contacts: AddressContact[] } | null> {
  const first = await db
    .prepare(
      `SELECT postal_code FROM contacts
       WHERE street IS NOT NULL AND street <> '' AND postal_code GLOB '[0-9][0-9][0-9][0-9][0-9]'
         AND (country IS NULL OR country = '' OR lower(country) IN ('de', 'deu', 'deutschland', 'germany'))
         AND (plant_checked_at IS NULL OR plant_checked_at < ?)
       LIMIT 1`,
    )
    .bind(asOf)
    .first<{ postal_code: string }>();
  if (!first) return null;
  const r = await db
    .prepare(
      `SELECT id, street, postal_code, country FROM contacts
       WHERE postal_code = ? AND street IS NOT NULL AND street <> '' AND (plant_checked_at IS NULL OR plant_checked_at < ?) LIMIT ?`,
    )
    .bind(first.postal_code, asOf, limit)
    .all<AddressContact>();
  return { plz: first.postal_code, contacts: r.results };
}
