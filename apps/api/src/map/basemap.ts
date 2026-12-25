/**
 * Eigene Hintergrundkarte (Wunsch des Nutzers 2026-12-18: „Eigene Karte in R2“).
 *
 * Quelle: Protomaps-Basiskarte (OpenStreetMap-Daten, ODbL – Namensnennung „© OpenStreetMap-Mitwirkende“ Pflicht),
 * täglicher Build als eine PMTiles-Datei auf build.protomaps.com. Laut Protomaps-Doku soll man nicht direkt darauf
 * verlinken, sondern den Ausschnitt in den eigenen Speicher kopieren – genau das passiert hier, einmalig:
 *
 *   1. start: Kopf und Verzeichnisse der Quelle lesen, alle Kacheln (Zoom 0–14) im Gebiet der Registerdaten
 *      (Firmensitz + Umkreis + Rand) bestimmen → Plan in R2 (basemap/<version>/plan.bin), Multipart-Upload anlegen.
 *   2. step: je Aufruf ein Teil von genau PART_SIZE Bytes aus der Quelle holen (Bereichsabrufe) → uploadPart.
 *   3. Ende: Upload abschließen (basemap/<version>/tiles.bin), Index nach Kachel-Nummer (index.bin) schreiben,
 *      ältere Fassungen löschen.
 *
 * Ausgeliefert wird nur über den Admin-Worker (hinter Cloudflare Access): GET /api/admin/map/tiles/<version>/z/x/y.
 * Beim Ansehen gehen keine Daten an Dritte. Liegt im Bilder-Bucket unter „basemap/“ – der öffentliche Worker liefert
 * aus diesem Bucket nur „img/…“ aus.
 */
import { bytesToHeader, findTile, zxyToTileId, type Entry, type Header } from "pmtiles";
import type { Env } from "../env.js";
import { loadMastrMeta } from "../mastr/plants.js";

export const BUILDS_URL = "https://build-metadata.protomaps.dev/builds.json";
export const SOURCE_BASE = "https://build.protomaps.com/";
export const PREFIX = "basemap/";
export const MAX_ZOOM = 14;
/** R2: alle Teile außer dem letzten gleich groß, mindestens 5 MiB. */
export const PART_SIZE = 10 * 1024 * 1024;
const MARGIN_KM = 15;
const SETTINGS_KEY = "basemap";
const LOCK_KEY = "basemap_lock";
/** Lücken bis zu dieser Größe werden mitgeladen, statt einen weiteren Abruf zu starten. */
const MAX_GAP = 256 * 1024;
const MAX_FAILURES = 6;

export type Bbox = [number, number, number, number];

export interface BasemapReady {
  version: string;
  build: string;
  bbox: Bbox;
  maxZoom: number;
  tiles: number;
  bytes: number;
  createdAt: string;
  by: string | null;
}

interface BasemapRun {
  version: string;
  build: string;
  bbox: Bbox;
  startedAt: string;
  by: string | null;
  uploadId: string;
  tiles: number;
  contents: number;
  totalBytes: number;
  partsTotal: number;
  parts: { partNumber: number; etag: string }[];
  failures: number;
}

export interface BasemapState {
  ready: BasemapReady | null;
  run: BasemapRun | null;
  lastError: { at: string; message: string } | null;
}

const EMPTY: BasemapState = { ready: null, run: null, lastError: null };

export async function loadBasemapState(db: D1Database): Promise<BasemapState> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(SETTINGS_KEY).first<{ value: string }>();
  if (!row) return { ...EMPTY };
  try {
    return { ...EMPTY, ...(JSON.parse(row.value) as Partial<BasemapState>) };
  } catch {
    return { ...EMPTY };
  }
}

async function saveState(db: D1Database, state: BasemapState, by: string | null = null): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .bind(SETTINGS_KEY, JSON.stringify(state), now, by ?? "system")
    .run();
}

async function acquireLock(db: D1Database, now: Date): Promise<boolean> {
  const until = new Date(now.getTime() + 120_000).toISOString();
  const r = await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE settings.value < ?`,
    )
    .bind(LOCK_KEY, until, now.toISOString(), now.toISOString())
    .run();
  return (r.meta.changes ?? 0) > 0;
}

async function releaseLock(db: D1Database): Promise<void> {
  await db.prepare(`UPDATE settings SET value = '' WHERE key = ?`).bind(LOCK_KEY).run();
}

// ---------- Gebiet und Kacheln ----------

/** Rechteck um den Firmensitz der Registerdaten (Umkreis + Rand), in Grad. */
export function bboxAround(lat: number, lon: number, radiusKm: number): Bbox {
  const r = radiusKm + MARGIN_KM;
  const dLat = r / 111.32;
  const dLon = r / (111.32 * Math.cos((lat * Math.PI) / 180));
  const f = (v: number) => Math.round(v * 1000) / 1000;
  return [f(lon - dLon), f(lat - dLat), f(lon + dLon), f(lat + dLat)];
}

function lonToX(lon: number, z: number): number {
  return Math.floor(((lon + 180) / 360) * 2 ** z);
}

function latToY(lat: number, z: number): number {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
}

/** Alle Kachel-Nummern (PMTiles-Hilbert-Nummerierung) im Rechteck bis maxZoom, aufsteigend. */
export function tileIdsInBbox(bbox: Bbox, maxZoom: number): number[] {
  const [minLon, minLat, maxLon, maxLat] = bbox;
  const ids: number[] = [];
  for (let z = 0; z <= maxZoom; z++) {
    const n = 2 ** z;
    const x0 = Math.max(0, lonToX(minLon, z));
    const x1 = Math.min(n - 1, lonToX(maxLon, z));
    const y0 = Math.max(0, latToY(maxLat, z));
    const y1 = Math.min(n - 1, latToY(minLat, z));
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) ids.push(zxyToTileId(z, x, y));
  }
  return ids.sort((a, b) => a - b);
}

// ---------- PMTiles lesen (Spezifikation v3) ----------

type Fetcher = typeof fetch;

async function fetchRange(fetcher: Fetcher, url: string, offset: number, length: number): Promise<Uint8Array> {
  const res = await fetcher(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` }, redirect: "manual" });
  if (res.status !== 206 && res.status !== 200) throw new Error(`Kartenquelle antwortet mit ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (res.status === 200) {
    // Server ohne Bereichsabruf: nur akzeptieren, wenn genau der Anfang verlangt war.
    if (offset !== 0) throw new Error("Kartenquelle unterstützt keine Bereichsabrufe");
    return buf.subarray(0, length);
  }
  if (buf.length !== length) throw new Error("Kartenquelle lieferte unvollständige Daten");
  return buf;
}

async function gunzip(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function readVarint(buf: Uint8Array, pos: { i: number }): number {
  let result = 0;
  let mul = 1;
  for (;;) {
    if (pos.i >= buf.length) throw new Error("Verzeichnis beschädigt");
    const b = buf[pos.i++]!;
    result += (b & 0x7f) * mul;
    if (b < 0x80) return result;
    mul *= 128;
    if (mul > 2 ** 56) throw new Error("Verzeichnis beschädigt");
  }
}

/** Verzeichnis (entpackt) → Einträge, wie in der PMTiles-v3-Spezifikation beschrieben. */
export function deserializeDirectory(buf: Uint8Array): Entry[] {
  const pos = { i: 0 };
  const n = readVarint(buf, pos);
  const entries: Entry[] = [];
  let last = 0;
  for (let k = 0; k < n; k++) {
    last += readVarint(buf, pos);
    entries.push({ tileId: last, offset: 0, length: 0, runLength: 1 });
  }
  for (const e of entries) e.runLength = readVarint(buf, pos);
  for (const e of entries) e.length = readVarint(buf, pos);
  for (let k = 0; k < n; k++) {
    const v = readVarint(buf, pos);
    const e = entries[k]!;
    if (v === 0 && k > 0) {
      const prev = entries[k - 1]!;
      e.offset = prev.offset + prev.length;
    } else {
      e.offset = v - 1;
    }
  }
  return entries;
}

export interface BasemapPlan {
  /** Inhalte (verschiedene Kachel-Daten) nach Lage in der Quelle: absoluter Versatz und Länge. */
  srcOffsets: Float64Array;
  lengths: Uint32Array;
  /** Kacheln nach Nummer, je mit Index des Inhalts. */
  tileIds: Uint32Array;
  contentIdx: Uint32Array;
}

/** Plant den Ausschnitt: welche Kacheln, wo in der Quelle. Liest nur Kopf und Verzeichnisse. */
export async function planExtract(fetcher: Fetcher, url: string, bbox: Bbox, maxZoom: number): Promise<{ header: Header; plan: BasemapPlan }> {
  const headBytes = await fetchRange(fetcher, url, 0, 127);
  const header = bytesToHeader(headBytes.slice().buffer as ArrayBuffer);
  if (header.specVersion !== 3) throw new Error("Unbekanntes Kartenformat");
  if (header.internalCompression !== 2 || header.tileCompression !== 2 || header.tileType !== 1) {
    throw new Error("Kartenquelle hat ein unerwartetes Format (erwartet: gzip-komprimierte Vektorkacheln)");
  }
  const root = deserializeDirectory(await gunzip(await fetchRange(fetcher, url, header.rootDirectoryOffset, header.rootDirectoryLength)));
  const leaves = new Map<number, Entry[]>();
  const loadLeaf = async (e: Entry): Promise<Entry[]> => {
    const off = header.leafDirectoryOffset + e.offset;
    let dir = leaves.get(off);
    if (!dir) {
      dir = deserializeDirectory(await gunzip(await fetchRange(fetcher, url, off, e.length)));
      leaves.set(off, dir);
    }
    return dir;
  };

  const wanted = tileIdsInBbox(bbox, Math.min(maxZoom, header.maxZoom));
  const contentBySrc = new Map<number, number>();
  const contents: { src: number; len: number }[] = [];
  const tiles: { id: number; src: number }[] = [];
  for (const id of wanted) {
    let dir = root;
    let entry: Entry | null = null;
    for (let depth = 0; depth < 4; depth++) {
      const e = findTile(dir, id);
      if (!e) break;
      if (e.runLength > 0) {
        entry = e;
        break;
      }
      dir = await loadLeaf(e);
    }
    if (!entry) continue; // Kachel ohne Inhalt (z. B. leer) – MapLibre bekommt dann „keine Kachel“.
    const src = header.tileDataOffset + entry.offset;
    if (!contentBySrc.has(src)) {
      contentBySrc.set(src, -1);
      contents.push({ src, len: entry.length });
    }
    tiles.push({ id, src });
  }
  contents.sort((a, b) => a.src - b.src);
  const srcOffsets = new Float64Array(contents.length);
  const lengths = new Uint32Array(contents.length);
  contents.forEach((c, i) => {
    srcOffsets[i] = c.src;
    lengths[i] = c.len;
    contentBySrc.set(c.src, i);
  });
  const tileIds = new Uint32Array(tiles.length);
  const contentIdx = new Uint32Array(tiles.length);
  tiles.forEach((t, i) => {
    tileIds[i] = t.id;
    contentIdx[i] = contentBySrc.get(t.src)!;
  });
  return { header, plan: { srcOffsets, lengths, tileIds, contentIdx } };
}

// Plan als Binärdatei: [nContents u32][nTiles u32] srcOffsets f64[] lengths u32[] tileIds u32[] contentIdx u32[]
export function encodePlan(p: BasemapPlan): Uint8Array {
  const nc = p.lengths.length;
  const nt = p.tileIds.length;
  const out = new Uint8Array(8 + nc * 8 + nc * 4 + nt * 8);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, nc, true);
  dv.setUint32(4, nt, true);
  let o = 8;
  for (let i = 0; i < nc; i++, o += 8) dv.setFloat64(o, p.srcOffsets[i]!, true);
  for (let i = 0; i < nc; i++, o += 4) dv.setUint32(o, p.lengths[i]!, true);
  for (let i = 0; i < nt; i++, o += 4) dv.setUint32(o, p.tileIds[i]!, true);
  for (let i = 0; i < nt; i++, o += 4) dv.setUint32(o, p.contentIdx[i]!, true);
  return out;
}

export function decodePlan(buf: Uint8Array): BasemapPlan {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const nc = dv.getUint32(0, true);
  const nt = dv.getUint32(4, true);
  const srcOffsets = new Float64Array(nc);
  const lengths = new Uint32Array(nc);
  const tileIds = new Uint32Array(nt);
  const contentIdx = new Uint32Array(nt);
  let o = 8;
  for (let i = 0; i < nc; i++, o += 8) srcOffsets[i] = dv.getFloat64(o, true);
  for (let i = 0; i < nc; i++, o += 4) lengths[i] = dv.getUint32(o, true);
  for (let i = 0; i < nt; i++, o += 4) tileIds[i] = dv.getUint32(o, true);
  for (let i = 0; i < nt; i++, o += 4) contentIdx[i] = dv.getUint32(o, true);
  return { srcOffsets, lengths, tileIds, contentIdx };
}

/** Position jedes Inhalts in der Zieldatei (Inhalte hintereinander in Quell-Reihenfolge). */
export function targetOffsets(lengths: Uint32Array): Float64Array {
  const out = new Float64Array(lengths.length + 1);
  for (let i = 0; i < lengths.length; i++) out[i + 1] = out[i]! + lengths[i]!;
  return out;
}

/**
 * Baut Teil Nummer `part` (ab 0) der Zieldatei: Bytes [part·size, (part+1)·size) der hintereinander
 * gelegten Inhalte. Benachbarte Inhalte werden mit einem Abruf geholt.
 */
export async function buildPart(fetcher: Fetcher, url: string, plan: BasemapPlan, part: number, size = PART_SIZE): Promise<Uint8Array> {
  const offs = targetOffsets(plan.lengths);
  const total = offs[offs.length - 1]!;
  const start = part * size;
  const end = Math.min(total, start + size);
  if (start >= end) return new Uint8Array(0);
  const out = new Uint8Array(end - start);
  // erster Inhalt, der über `start` hinausreicht
  let lo = 0;
  let hi = plan.lengths.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offs[mid + 1]! <= start) lo = mid + 1;
    else hi = mid;
  }
  let i = lo;
  while (i < plan.lengths.length && offs[i]! < end) {
    // Gruppe benachbarter Inhalte für einen Abruf
    let j = i;
    while (
      j + 1 < plan.lengths.length &&
      offs[j + 1]! < end &&
      plan.srcOffsets[j + 1]! - (plan.srcOffsets[j]! + plan.lengths[j]!) <= MAX_GAP &&
      plan.srcOffsets[j + 1]! + plan.lengths[j + 1]! - plan.srcOffsets[i]! <= 2 * size
    ) {
      j++;
    }
    const groupStart = plan.srcOffsets[i]!;
    const groupLen = plan.srcOffsets[j]! + plan.lengths[j]! - groupStart;
    const data = await fetchRange(fetcher, url, groupStart, groupLen);
    for (let k = i; k <= j; k++) {
      const cStart = offs[k]!;
      const cEnd = offs[k + 1]!;
      const from = Math.max(cStart, start);
      const to = Math.min(cEnd, end);
      if (from >= to) continue;
      const srcRel = plan.srcOffsets[k]! - groupStart + (from - cStart);
      out.set(data.subarray(srcRel, srcRel + (to - from)), from - start);
    }
    i = j + 1;
  }
  return out;
}

/** Index der fertigen Datei: je Kachel [Nummer u32, Versatz u32, Länge u32], nach Nummer sortiert. */
export function encodeIndex(plan: BasemapPlan): Uint8Array {
  const offs = targetOffsets(plan.lengths);
  const n = plan.tileIds.length;
  const out = new Uint8Array(n * 12);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < n; i++) {
    const c = plan.contentIdx[i]!;
    dv.setUint32(i * 12, plan.tileIds[i]!, true);
    dv.setUint32(i * 12 + 4, offs[c]!, true);
    dv.setUint32(i * 12 + 8, plan.lengths[c]!, true);
  }
  return out;
}

export function lookupIndex(index: Uint8Array, tileId: number): { offset: number; length: number } | null {
  const dv = new DataView(index.buffer, index.byteOffset, index.byteLength);
  let lo = 0;
  let hi = index.byteLength / 12 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const id = dv.getUint32(mid * 12, true);
    if (id === tileId) return { offset: dv.getUint32(mid * 12 + 4, true), length: dv.getUint32(mid * 12 + 8, true) };
    if (id < tileId) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

// ---------- Ablauf ----------

export async function latestBuild(fetcher: Fetcher): Promise<string> {
  const res = await fetcher(BUILDS_URL, { redirect: "manual" });
  if (!res.ok) throw new Error(`Liste der Kartenstände nicht abrufbar (${res.status})`);
  const list = (await res.json()) as { key?: unknown; version?: unknown }[];
  // Stil @protomaps/basemaps 5.x passt zu Basiskarte Version 4.
  const keys = list
    .filter((b) => typeof b.key === "string" && /^\d{8}\.pmtiles$/.test(b.key) && typeof b.version === "string" && b.version.startsWith("4."))
    .map((b) => b.key as string)
    .sort();
  const key = keys[keys.length - 1];
  if (!key) throw new Error("Kein passender Kartenstand gefunden");
  return key;
}

export async function basemapBbox(db: D1Database): Promise<Bbox> {
  const meta = await loadMastrMeta(db);
  const plz = meta?.originPostalCode ?? "97631";
  const radius = meta?.radiusKm ?? 100;
  const p = await db.prepare(`SELECT lat, lon FROM postal_codes WHERE plz = ?`).bind(plz).first<{ lat: number; lon: number }>();
  if (!p) throw new Error(`PLZ ${plz} des Firmensitzes unbekannt`);
  return bboxAround(p.lat, p.lon, radius);
}

/** Neue Karte anlegen (bzw. aktualisieren). Liest Verzeichnisse, legt Plan und Multipart-Upload an. */
export async function startBasemap(env: Env, by: string | null, fetcher: Fetcher = fetch, now = new Date()): Promise<BasemapState> {
  const bucket = env.IMAGES;
  if (!bucket) throw new Error("Bilder-Speicher (R2) fehlt");
  const db = env.DB;
  const state = await loadBasemapState(db);
  if (state.run) return state;
  const build = await latestBuild(fetcher);
  const bbox = await basemapBbox(db);
  const { plan } = await planExtract(fetcher, SOURCE_BASE + build, bbox, MAX_ZOOM);
  if (!plan.tileIds.length) throw new Error("Im Gebiet wurden keine Kartenkacheln gefunden");
  const version = `${build.slice(0, 8)}-${now.getTime().toString(36)}`;
  await bucket.put(`${PREFIX}${version}/plan.bin`, encodePlan(plan));
  const upload = await bucket.createMultipartUpload(`${PREFIX}${version}/tiles.bin`, {
    httpMetadata: { contentType: "application/octet-stream" },
  });
  const totalBytes = targetOffsets(plan.lengths)[plan.lengths.length]!;
  state.run = {
    version,
    build,
    bbox,
    startedAt: now.toISOString(),
    by,
    uploadId: upload.uploadId,
    tiles: plan.tileIds.length,
    contents: plan.lengths.length,
    totalBytes,
    partsTotal: Math.max(1, Math.ceil(totalBytes / PART_SIZE)),
    parts: [],
    failures: 0,
  };
  state.lastError = null;
  await saveState(db, state, by);
  return state;
}

/** Ein Teil kopieren bzw. am Ende abschließen. Wird von der geöffneten Einstellungsseite wiederholt aufgerufen. */
export async function stepBasemap(env: Env, fetcher: Fetcher = fetch, now = new Date()): Promise<"idle" | "locked" | "running" | "finished" | "failed"> {
  const bucket = env.IMAGES;
  if (!bucket) return "idle";
  const db = env.DB;
  if (!(await acquireLock(db, now))) return "locked";
  try {
    const state = await loadBasemapState(db);
    const run = state.run;
    if (!run) return "idle";
    try {
      const planObj = await bucket.get(`${PREFIX}${run.version}/plan.bin`);
      if (!planObj) throw new Error("Plan der Karte fehlt");
      const plan = decodePlan(new Uint8Array(await planObj.arrayBuffer()));
      const upload = bucket.resumeMultipartUpload(`${PREFIX}${run.version}/tiles.bin`, run.uploadId);
      if (run.parts.length < run.partsTotal) {
        const part = run.parts.length;
        const data = await buildPart(fetcher, SOURCE_BASE + run.build, plan, part);
        const uploaded = await upload.uploadPart(part + 1, data);
        run.parts.push({ partNumber: uploaded.partNumber, etag: uploaded.etag });
        run.failures = 0;
        await saveState(db, state);
        return "running";
      }
      await upload.complete(run.parts);
      await bucket.put(`${PREFIX}${run.version}/index.bin`, encodeIndex(plan));
      await bucket.delete(`${PREFIX}${run.version}/plan.bin`);
      const previous = state.ready?.version;
      state.ready = {
        version: run.version,
        build: run.build,
        bbox: run.bbox,
        maxZoom: MAX_ZOOM,
        tiles: run.tiles,
        bytes: run.totalBytes,
        createdAt: now.toISOString(),
        by: run.by,
      };
      state.run = null;
      await saveState(db, state);
      if (previous && previous !== run.version) await deleteVersion(bucket, previous);
      return "finished";
    } catch (e) {
      run.failures += 1;
      state.lastError = { at: now.toISOString(), message: e instanceof Error ? e.message : String(e) };
      if (run.failures >= MAX_FAILURES) {
        await abortRun(bucket, run);
        state.run = null;
      }
      await saveState(db, state);
      return "failed";
    }
  } finally {
    await releaseLock(db);
  }
}

async function abortRun(bucket: R2Bucket, run: BasemapRun): Promise<void> {
  try {
    await bucket.resumeMultipartUpload(`${PREFIX}${run.version}/tiles.bin`, run.uploadId).abort();
  } catch {
    /* läuft nach 7 Tagen ohnehin ab */
  }
  await bucket.delete(`${PREFIX}${run.version}/plan.bin`);
}

/** Laufende Einrichtung abbrechen. */
export async function cancelBasemap(env: Env, by: string | null): Promise<BasemapState> {
  const db = env.DB;
  const state = await loadBasemapState(db);
  if (state.run && env.IMAGES) await abortRun(env.IMAGES, state.run);
  state.run = null;
  await saveState(db, state, by);
  return state;
}

async function deleteVersion(bucket: R2Bucket, version: string): Promise<void> {
  const list = await bucket.list({ prefix: `${PREFIX}${version}/` });
  if (list.objects.length) await bucket.delete(list.objects.map((o) => o.key));
}

// ---------- Ausliefern ----------

const indexCache = new Map<string, Uint8Array>();

export function isBasemapVersion(v: string): boolean {
  return /^\d{8}-[0-9a-z]{6,12}$/.test(v);
}

export async function readTile(bucket: R2Bucket, version: string, z: number, x: number, y: number): Promise<ReadableStream | null> {
  if (z < 0 || z > MAX_ZOOM || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) return null;
  let index = indexCache.get(version);
  if (!index) {
    const obj = await bucket.get(`${PREFIX}${version}/index.bin`);
    if (!obj) return null;
    index = new Uint8Array(await obj.arrayBuffer());
    indexCache.clear();
    indexCache.set(version, index);
  }
  const hit = lookupIndex(index, zxyToTileId(z, x, y));
  if (!hit) return null;
  const obj = await bucket.get(`${PREFIX}${version}/tiles.bin`, { range: { offset: hit.offset, length: hit.length } });
  return obj ? obj.body : null;
}
