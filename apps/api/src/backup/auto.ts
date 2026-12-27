/**
 * Automatische Datensicherung (Wunsch des Nutzers 2026-12-16).
 *
 * Jede Nacht ab BACKUP_HOUR Uhr deutscher Zeit werden alle Tabellen in den eigenen R2-Bucket `pv-mail-backups`
 * (EU-Gerichtsbarkeit, nur Admin-Worker, nicht öffentlich) geschrieben – in Etappen über den Minuten-Takt:
 *   backups/<id>/<tabelle>/<nr>.json.gz   (JSON-Array der Zeilen, gzip)
 *   backups/<id>/manifest.json            (erst am Ende → nur Sicherungen mit Manifest sind vollständig)
 * <id> = „JJJJ-MM-TT-HHMM“ (deutsche Zeit beim Start). Ältere als retentionDays werden gelöscht, unvollständige
 * Reste nach 2 Tagen. Die Sicherung entsteht über einige Minuten – kein exakter Zeitpunkt; dafür gibt es
 * zusätzlich D1 Time Travel. Keine Secrets (liegen nicht in der Datenbank), keine Bilder.
 */
import type { Env } from "../env.js";
import { berlinParts } from "../automations/anniversaries.js";
import { insertEventStmt } from "../lib/events.js";

export const BACKUP_HOUR = 2;
export const BACKUP_FORMAT = "mc-marketing-cockpit-backup-parts";
const SETTINGS_KEY = "backup_auto";
const PREFIX = "backups/";
const SKIP = /^(sqlite_|_cf_|d1_migrations$)/;
/** Tabellen mit großen Textspalten (HTML, Design) in kleineren Teilen. */
const SMALL_PARTS = new Set(["templates", "campaigns", "automations", "brand_templates", "settings", "leads"]);
const ROWS_PER_PART = 2000;
const ROWS_PER_SMALL_PART = 25;
const MAX_PARTS_PER_TICK = 12;
const TICK_BUDGET_MS = 15_000;
const MAX_FAILURES = 10;

export interface BackupTableInfo {
  name: string;
  rows: number;
  parts: number;
}

export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  version: 1;
  id: string;
  trigger: "nightly" | "manual";
  startedAt: string;
  finishedAt: string;
  rows: number;
  bytes: number;
  tables: BackupTableInfo[];
}

interface RunState {
  id: string;
  trigger: "nightly" | "manual";
  startedAt: string;
  by: string | null;
  tables: string[];
  tableIdx: number;
  after: number;
  part: number;
  rows: number;
  bytes: number;
  done: BackupTableInfo[];
  failures: number;
}

export interface BackupState {
  enabled: boolean;
  retentionDays: number;
  /** Tag (deutsche Zeit), an dem die nächtliche Sicherung zuletzt gestartet wurde. */
  nightlyDate: string | null;
  run: RunState | null;
  last: { id: string; finishedAt: string; rows: number; bytes: number; tables: number } | null;
  lastError: { at: string; message: string } | null;
}

export interface PinInfo {
  at: string;
  by: string | null;
  note: string;
}

export const PIN_NOTE_MAX = 200;
export const MAX_PINNED = 50;
/** Eigener Eintrag (nicht in backup_auto), damit ein laufender Takt frische Markierungen nicht überschreibt. */
const PINS_KEY = "backup_pins";

/** Dauerhaft behaltene Sicherungen: Kennung → Markierung. */
export async function loadBackupPins(db: D1Database): Promise<Record<string, PinInfo>> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(PINS_KEY).first<{ value: string }>();
  if (!row) return {};
  try {
    const v = JSON.parse(row.value) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, PinInfo>) : {};
  } catch {
    return {};
  }
}

export async function saveBackupPins(db: D1Database, pins: Record<string, PinInfo>, by: string | null): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .bind(PINS_KEY, JSON.stringify(pins), new Date().toISOString(), by)
    .run();
}

export const DEFAULT_BACKUP_STATE: BackupState = { enabled: true, retentionDays: 30, nightlyDate: null, run: null, last: null, lastError: null };
export const RETENTION_LIMITS = { min: 7, max: 90 };

export async function loadBackupState(db: D1Database): Promise<BackupState> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(SETTINGS_KEY).first<{ value: string }>();
  if (!row) return { ...DEFAULT_BACKUP_STATE };
  try {
    return { ...DEFAULT_BACKUP_STATE, ...(JSON.parse(row.value) as Partial<BackupState>) };
  } catch {
    return { ...DEFAULT_BACKUP_STATE };
  }
}

export async function saveBackupState(db: D1Database, state: BackupState, by: string | null = null): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .bind(SETTINGS_KEY, JSON.stringify(state), new Date().toISOString(), by)
    .run();
}

export async function backupTableNames(db: D1Database): Promise<string[]> {
  const r = await db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all<{ name: string }>();
  return r.results.map((t) => t.name).filter((n) => !SKIP.test(n) && /^[a-z_][a-z0-9_]*$/.test(n));
}

/** Kennung einer Sicherung: „JJJJ-MM-TT-HHMM“ in deutscher Zeit. */
export function backupId(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}-${get("hour")}${get("minute")}`;
}

export const isBackupId = (id: string) => /^\d{4}-\d{2}-\d{2}-\d{4}$/.test(id);
const partKey = (id: string, table: string, part: number) => `${PREFIX}${id}/${table}/${String(part).padStart(5, "0")}.json.gz`;
const manifestKey = (id: string) => `${PREFIX}${id}/manifest.json`;

async function gzip(text: string): Promise<ArrayBuffer> {
  return new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
}

async function gunzip(body: ReadableStream): Promise<string> {
  return new Response(body.pipeThrough(new DecompressionStream("gzip"))).text();
}

/** Startet eine Sicherung (läuft dann im Minuten-Takt). false, wenn schon eine läuft. */
export async function startBackup(env: Env, trigger: "nightly" | "manual", by: string | null, now = new Date()): Promise<boolean> {
  const db = env.DB;
  const state = await loadBackupState(db);
  if (state.run) return false;
  let id = backupId(now);
  // Zwei Starts in derselben Minute: nicht dieselben Dateien überschreiben.
  if (state.last?.id === id) id = backupId(new Date(now.getTime() + 60_000));
  state.run = { id, trigger, startedAt: now.toISOString(), by, tables: await backupTableNames(db), tableIdx: 0, after: 0, part: 0, rows: 0, bytes: 0, done: [], failures: 0 };
  if (trigger === "nightly") state.nightlyDate = berlinParts(now).date;
  await saveBackupState(db, state, by);
  return true;
}

/** Schreibt Teile, bis die Zeit/Teilezahl des Takts aufgebraucht ist. true = Sicherung fertig. */
async function advance(env: Env, bucket: R2Bucket, state: BackupState, now: Date): Promise<boolean> {
  const db = env.DB;
  const run = state.run!;
  const started = Date.now();
  let parts = 0;
  while (run.tableIdx < run.tables.length && parts < MAX_PARTS_PER_TICK && Date.now() - started < TICK_BUDGET_MS) {
    const table = run.tables[run.tableIdx]!;
    const limit = SMALL_PARTS.has(table) ? ROWS_PER_SMALL_PART : ROWS_PER_PART;
    let rows: Record<string, unknown>[] = [];
    try {
      const r = await db.prepare(`SELECT rowid AS _rowid, * FROM "${table}" WHERE rowid > ? ORDER BY rowid LIMIT ?`).bind(run.after, limit).all<Record<string, unknown>>();
      rows = r.results;
    } catch (e) {
      // Tabelle seit dem Start entfernt (Migration) → überspringen.
      if (/no such table/i.test(e instanceof Error ? e.message : String(e))) {
        run.tableIdx++;
        run.after = 0;
        run.part = 0;
        continue;
      }
      throw e;
    }
    const last = rows.length ? Number(rows[rows.length - 1]!._rowid) : run.after;
    for (const row of rows) delete row._rowid;
    // Auch eine leere Tabelle bekommt einen Teil – so ist beim Wiederherstellen klar, dass sie existierte.
    if (rows.length || run.part === 0) {
      const body = await gzip(JSON.stringify(rows));
      await bucket.put(partKey(run.id, table, run.part), body, { httpMetadata: { contentType: "application/json", contentEncoding: "gzip" } });
      run.part++;
      run.rows += rows.length;
      run.bytes += body.byteLength;
      parts++;
      const info = run.done.find((t) => t.name === table);
      if (info) {
        info.rows += rows.length;
        info.parts = run.part;
      } else run.done.push({ name: table, rows: rows.length, parts: run.part });
    }
    if (rows.length === limit) run.after = last;
    else {
      run.tableIdx++;
      run.after = 0;
      run.part = 0;
    }
  }
  if (run.tableIdx < run.tables.length) return false;

  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    version: 1,
    id: run.id,
    trigger: run.trigger,
    startedAt: run.startedAt,
    finishedAt: now.toISOString(),
    rows: run.rows,
    bytes: run.bytes,
    tables: run.done,
  };
  await bucket.put(manifestKey(run.id), JSON.stringify(manifest), { httpMetadata: { contentType: "application/json" } });
  state.last = { id: run.id, finishedAt: manifest.finishedAt, rows: run.rows, bytes: run.bytes, tables: run.done.length };
  state.run = null;
  state.lastError = null;
  await insertEventStmt(db, { type: "backup.auto_created", contactId: null, data: { id: manifest.id, trigger: manifest.trigger, rows: manifest.rows, bytes: manifest.bytes, by: run.by } }).run();
  return true;
}

/** Alle Sicherungen im Bucket (Kennungen), neueste zuerst. */
export async function listBackupIds(bucket: R2Bucket): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const r = await bucket.list({ prefix: PREFIX, delimiter: "/", cursor });
    for (const p of r.delimitedPrefixes) {
      const id = p.slice(PREFIX.length).replace(/\/$/, "");
      if (isBackupId(id)) ids.push(id);
    }
    cursor = r.truncated ? r.cursor : undefined;
  } while (cursor);
  return ids.sort().reverse();
}

export async function readManifest(bucket: R2Bucket, id: string): Promise<BackupManifest | null> {
  const obj = await bucket.get(manifestKey(id));
  if (!obj) return null;
  try {
    const m = (await obj.json()) as BackupManifest;
    return m.format === BACKUP_FORMAT ? m : null;
  } catch {
    return null;
  }
}

/** Zeilen eines Teils (entpackt). null, wenn es den Teil nicht gibt. */
export async function readPart(bucket: R2Bucket, id: string, table: string, part: number): Promise<unknown[] | null> {
  const obj = await bucket.get(partKey(id, table, part));
  if (!obj) return null;
  return JSON.parse(await gunzip(obj.body)) as unknown[];
}

/** Löscht eine Sicherung samt aller Teile. */
export async function deleteBackup(bucket: R2Bucket, id: string): Promise<number> {
  let deleted = 0;
  let cursor: string | undefined;
  do {
    const r = await bucket.list({ prefix: `${PREFIX}${id}/`, cursor, limit: 1000 });
    const keys = r.objects.map((o) => o.key);
    if (keys.length) {
      await bucket.delete(keys);
      deleted += keys.length;
    }
    cursor = r.truncated ? r.cursor : undefined;
  } while (cursor);
  return deleted;
}

/** Alter einer Sicherung in Tagen (nach ihrer Kennung). */
function ageDays(id: string, now: Date): number {
  const t = Date.parse(`${id.slice(0, 10)}T00:00:00Z`);
  return Math.floor((now.getTime() - t) / 86_400_000);
}

/** Entfernt Sicherungen älter als retentionDays und unvollständige Reste (ohne Manifest, älter als 2 Tage); dauerhaft behaltene nie. */
export async function pruneBackups(bucket: R2Bucket, state: BackupState, now: Date, pins: Record<string, PinInfo> = {}): Promise<string[]> {
  const removed: string[] = [];
  for (const id of await listBackupIds(bucket)) {
    if (id === state.run?.id || pins[id]) continue;
    const age = ageDays(id, now);
    const expired = age > state.retentionDays;
    const orphan = age > 2 && !(await bucket.head(manifestKey(id)));
    // Die jüngste vollständige Sicherung bleibt immer erhalten (z. B. wenn nachts länger nichts lief).
    if ((expired || orphan) && id !== state.last?.id) {
      await deleteBackup(bucket, id);
      removed.push(id);
    }
  }
  return removed;
}

const LOCK_KEY = "backup_lock";

/** Sperre gegen gleichzeitige Etappen (Minuten-Takt und geöffnete Seite). */
async function acquireLock(db: D1Database, now: Date): Promise<boolean> {
  const until = new Date(now.getTime() + 60_000).toISOString();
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

/** Minuten-Takt: nächtliche Sicherung starten, laufende fortsetzen, danach aufräumen. Im Leerlauf 1 gelesene Zeile. */
export async function runBackupTick(env: Env, now = new Date()): Promise<"idle" | "started" | "running" | "finished" | "failed" | "no_bucket" | "locked"> {
  const bucket = env.BACKUPS;
  if (!bucket || env.WORKER_ROLE === "public") return "no_bucket";
  const db = env.DB;
  const state = await loadBackupState(db);
  if (!state.run) {
    const { date, hour } = berlinParts(now);
    if (!state.enabled || hour < BACKUP_HOUR || state.nightlyDate === date) return "idle";
  }
  if (!(await acquireLock(db, now))) return "locked";
  try {
    return await tick(env, bucket, now);
  } finally {
    await releaseLock(db);
  }
}

async function tick(env: Env, bucket: R2Bucket, now: Date): Promise<"idle" | "started" | "running" | "finished" | "failed"> {
  const db = env.DB;
  let state = await loadBackupState(db);
  let result: "idle" | "started" | "running" | "finished" | "failed" = "idle";
  if (!state.run) {
    const { date, hour } = berlinParts(now);
    if (!state.enabled || hour < BACKUP_HOUR || state.nightlyDate === date) return "idle";
    await startBackup(env, "nightly", null, now);
    state = await loadBackupState(db);
    result = "started";
  }
  try {
    const finished = await advance(env, bucket, state, now);
    if (finished) {
      await pruneBackups(bucket, state, now, await loadBackupPins(db));
      result = "finished";
    } else if (result === "idle") result = "running";
    if (state.run) state.run.failures = 0;
    await saveBackupState(db, state);
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    state.lastError = { at: now.toISOString(), message };
    if (state.run) {
      state.run.failures++;
      // Dauerhafter Fehler: abbrechen; die Reste ohne Manifest räumt pruneBackups später weg.
      if (state.run.failures >= MAX_FAILURES) state.run = null;
    }
    await saveBackupState(db, state);
    return "failed";
  }
  return result;
}
