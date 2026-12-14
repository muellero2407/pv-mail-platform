/**
 * PV-Anlagen und Speicher aus dem Marktstammdatenregister (Bundesnetzagentur, DL-DE BY 2.0).
 * Die Anlagen liegen je PLZ als Dateien in den Admin-Assets (/data/mastr/<plz>.json.gz, <plz>.a.json.gz = nur mit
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
  b?: string; // Betreibernummer (ABR…)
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
  b?: string; // Betreibernummer (ABR…)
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
/** Betreibernummer (Marktakteur Anlagenbetreiber). */
export const OPERATOR_NR = /^ABR\d{9,15}$/;

/** Rohtext der (gzip-)Datei einer PLZ. null = PLZ nicht im Datenbestand (außerhalb des Umkreises). */
export async function loadShardText(assets: Fetcher | undefined, plz: string, addressOnly = false): Promise<string | null> {
  if (!assets || !/^\d{5}$/.test(plz)) return null;
  const res = await assets.fetch(`https://assets.invalid/data/mastr/${plz}${addressOnly ? ".a" : ""}.json.gz`);
  if (!res.ok || !res.body) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  // Unbekannte Dateien liefern die Admin-Seite (SPA) → nur echte gzip-Daten zählen.
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return null;
  try {
    return await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
  } catch {
    return null;
  }
}

/** Ganze Datei als Objekt – nur für die kleinen Adressdateien (CPU-Grenze). */
export async function loadShard(assets: Fetcher | undefined, plz: string, addressOnly = false): Promise<Shard | null> {
  const text = await loadShardText(assets, plz, addressOnly);
  if (!text) return null;
  try {
    const s = JSON.parse(text) as Shard;
    return Array.isArray(s.pv) && Array.isArray(s.sp) ? s : null;
  } catch {
    return null;
  }
}

/** asOf aus dem Dateianfang. */
function asOfOf(text: string): string {
  return /"asOf":"([0-9-]{10})"/.exec(text.slice(0, 80))?.[1] ?? "";
}

/** Ende des Objekts ab `start` („{“), Zeichenketten werden übersprungen. */
function objectEnd(text: string, start: number): number {
  let inStr = false;
  for (let i = start + 1; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (inStr) {
      if (ch === 92) i++; // \ → nächstes Zeichen überspringen
      else if (ch === 34) inStr = false;
    } else if (ch === 34) inStr = true;
    else if (ch === 125) return i; // }
  }
  return -1;
}

/**
 * Einheiten-Objekte heraussuchen, in denen `needle` vorkommt – ohne die ganze Datei zu parsen (CPU-Grenze).
 * Jedes Objekt beginnt mit {"n":" (Reihenfolge aus dem Erzeugungsskript), Einheiten sind nicht verschachtelt.
 */
function objectsWith(text: string, needle: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  let i = text.indexOf(needle);
  while (i >= 0) {
    const start = text.lastIndexOf('{"n":"', i);
    const end = start >= 0 ? objectEnd(text, start) : -1;
    if (end > i) {
      try {
        out.push(JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>);
      } catch {
        /* unvollständig – überspringen */
      }
    }
    i = text.indexOf(needle, Math.max(end, i + needle.length));
  }
  return out;
}

/** Abschnittsgrenze zwischen PV- und Speicherliste, damit die Art feststeht. */
function storageStart(text: string): number {
  const i = text.indexOf('"sp":[');
  return i < 0 ? text.length : i;
}

/** Einheit per Nummer (+ zugehörige Speicher/PV) aus dem Rohtext. */
export function findInText(text: string, nr: string): { kind: PlantKind; unit: PvUnit | StorageUnit; storages: StorageUnit[]; pv: PvUnit | null } | null {
  const spAt = storageStart(text);
  const needle = `"n":"${nr}"`;
  const at = text.indexOf(needle);
  if (at < 0) return null;
  const [unit] = objectsWith(text.slice(at < spAt ? 0 : spAt), needle);
  if (!unit) return null;
  if (at < spAt) {
    const storages = objectsWith(text.slice(spAt), `"pv":"${nr}"`) as unknown as StorageUnit[];
    return { kind: "pv", unit: unit as unknown as PvUnit, storages, pv: null };
  }
  const pvNr = (unit as unknown as StorageUnit).pv;
  const pv = pvNr ? ((objectsWith(text.slice(0, spAt), `"n":"${pvNr}"`)[0] as unknown as PvUnit | undefined) ?? null) : null;
  return { kind: "storage", unit: unit as unknown as StorageUnit, storages: [], pv };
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
  source: PlantSource;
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

export type PlantSource = "manual" | "address" | "operator" | "registration";

function upsertPlant(db: D1Database, contactId: string, kind: PlantKind, plz: string, unit: PvUnit | StorageUnit, asOf: string, status: PlantStatus, source: PlantSource, by: string, now: string) {
  return db
    .prepare(
      `INSERT INTO contact_plants (contact_id, mastr_nr, kind, plz, status, source, data, data_as_of, created_at, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (contact_id, mastr_nr) DO UPDATE SET data = excluded.data, data_as_of = excluded.data_as_of, plz = excluded.plz,
         status = CASE WHEN contact_plants.status = 'rejected' AND excluded.source IN ('address', 'operator') AND excluded.status = 'suggested' THEN 'rejected'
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
  const text = await loadShardText(assets, plz);
  if (!text) return "not_in_data";
  const hit = findInText(text, nr);
  if (!hit) return "not_found";
  const asOf = asOfOf(text);
  const stmts = [upsertPlant(db, contactId, hit.kind, plz, hit.unit, asOf, "linked", "manual", by, now)];
  for (const s of hit.storages) stmts.push(upsertPlant(db, contactId, "storage", plz, s, asOf, "linked", "manual", by, now));
  if (hit.pv) stmts.push(upsertPlant(db, contactId, "pv", plz, hit.pv, asOf, "linked", "manual", by, now));
  await db.batch(stmts);
  await updatePlantSummary(db, contactId);
  return "ok";
}

/**
 * Anlage aus einer Registrierungsbestätigung verknüpfen: bevorzugt mit dem Stand aus den Registerdaten
 * (inkl. gemeinsam registriertem Speicher bzw. PV); ist die Einheit dort (noch) nicht enthalten – z. B. neuer als der
 * letzte Export –, mit den Angaben aus dem Dokument.
 */
export async function linkPlantFromDocument(
  db: D1Database,
  assets: Fetcher | undefined,
  contactId: string,
  kind: PlantKind | null,
  plz: string | null,
  unit: PvUnit | StorageUnit,
  asOf: string,
  by: string,
  now = new Date().toISOString(),
): Promise<"register" | "document" | "unknown_kind"> {
  if (plz) {
    const text = await loadShardText(assets, plz);
    const hit = text ? findInText(text, unit.n) : null;
    if (text && hit) {
      const registerAsOf = asOfOf(text);
      const stmts = [upsertPlant(db, contactId, hit.kind, plz, hit.unit, registerAsOf, "linked", "registration", by, now)];
      for (const s of hit.storages) stmts.push(upsertPlant(db, contactId, "storage", plz, s, registerAsOf, "linked", "registration", by, now));
      if (hit.pv) stmts.push(upsertPlant(db, contactId, "pv", plz, hit.pv, registerAsOf, "linked", "registration", by, now));
      await db.batch(stmts);
      await updatePlantSummary(db, contactId);
      return "register";
    }
  }
  if (!kind) return "unknown_kind";
  await upsertPlant(db, contactId, kind, plz ?? "", unit, asOf, "linked", "registration", by, now).run();
  await updatePlantSummary(db, contactId);
  return "document";
}

/** PLZ, in denen ein Betreiber (ABR…) Anlagen hat – aus /data/mastr/abr/<letzte zwei Ziffern>.json.gz. null = Datei fehlt. */
export async function operatorPostalCodes(assets: Fetcher | undefined, abr: string): Promise<string[] | null> {
  if (!assets || !OPERATOR_NR.test(abr)) return null;
  const res = await assets.fetch(`https://assets.invalid/data/mastr/abr/${abr.slice(-2)}.json.gz`);
  if (!res.ok || !res.body) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return null;
  let text: string;
  try {
    text = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
  } catch {
    return null;
  }
  // Nur den Eintrag dieses Betreibers lesen (Datei nicht ganz parsen).
  const m = new RegExp(`"${abr}":(\\[[^\\]]*\\])`).exec(text);
  if (!m) return [];
  try {
    const list = JSON.parse(m[1] ?? "[]") as unknown;
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string" && /^\d{5}$/.test(x)) : [];
  } catch {
    return [];
  }
}

/** Höchstens so viele PLZ-Dateien je Betreiber lesen (CPU-Grenze); Betreiber mit mehr Orten sind keine Privatkunden. */
export const OPERATOR_MAX_PLZ = 6;

/**
 * Alle Anlagen eines Betreibers (ABR…) im Datenbestand mit dem Kontakt verknüpfen – auch private Kleinanlagen ohne Anschrift.
 * status linked = vom Team eingetragen, suggested = aus einem Abgleich (Team bestätigt).
 */
export async function linkOperatorPlants(
  db: D1Database,
  assets: Fetcher | undefined,
  contactId: string,
  abr: string,
  by: string,
  status: "linked" | "suggested" = "linked",
  now = new Date().toISOString(),
): Promise<{ result: "ok" | "not_in_data" | "not_found" | "too_many"; units: number }> {
  const plzs = await operatorPostalCodes(assets, abr);
  if (plzs === null) return { result: "not_in_data", units: 0 };
  if (!plzs.length) return { result: "not_found", units: 0 };
  if (plzs.length > OPERATOR_MAX_PLZ) return { result: "too_many", units: 0 };
  const stmts: D1PreparedStatement[] = [];
  const needle = `"b":"${abr}"`;
  for (const plz of plzs) {
    const text = await loadShardText(assets, plz);
    if (!text) continue;
    const asOf = asOfOf(text);
    const spAt = storageStart(text);
    for (const u of objectsWith(text.slice(0, spAt), needle)) stmts.push(upsertPlant(db, contactId, "pv", plz, u as unknown as PvUnit, asOf, status, "operator", by, now));
    for (const u of objectsWith(text.slice(spAt), needle)) stmts.push(upsertPlant(db, contactId, "storage", plz, u as unknown as StorageUnit, asOf, status, "operator", by, now));
  }
  if (!stmts.length) return { result: "not_found", units: 0 };
  await db.batch(stmts);
  await updatePlantSummary(db, contactId);
  return { result: "ok", units: stmts.length };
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
