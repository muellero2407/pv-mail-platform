import { Hono } from "hono";
import { insertEventStmt } from "../lib/events.js";
import type { AppEnv } from "../types.js";
import {
  BACKUP_HOUR,
  MAX_PINNED,
  PIN_NOTE_MAX,
  RETENTION_LIMITS,
  type PinInfo,
  deleteBackup,
  isBackupId,
  listBackupIds,
  loadBackupPins,
  loadBackupState,
  readManifest,
  readPart,
  runBackupTick,
  saveBackupPins,
  saveBackupState,
  startBackup,
} from "../backup/auto.js";

/**
 * Einstellungen → System → Datensicherung (Wunsch des Nutzers 2026-12-13).
 * Der Browser lädt alle Tabellen seitenweise (Free-Tarif: 10 ms CPU je Aufruf) und baut daraus eine Datei.
 * Nur lesend. Secrets liegen nicht in der Datenbank (Worker-Secrets), sind also nie enthalten.
 */
const SKIP = /^(sqlite_|_cf_|d1_migrations$)/;
/** Tabellen mit großen Textspalten (HTML, Design) in kleineren Seiten. */
const SMALL_PAGES = new Set(["templates", "campaigns", "automations", "brand_templates", "settings"]);

async function tableNames(db: D1Database): Promise<string[]> {
  const r = await db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all<{ name: string }>();
  return r.results.map((t) => t.name).filter((n) => !SKIP.test(n) && /^[a-z_][a-z0-9_]*$/.test(n));
}

export function backupRoutes() {
  const app = new Hono<AppEnv>();

  /** Übersicht: Tabellen mit Zeilenzahl. Protokolliert, wer eine Sicherung startet. */
  app.get("/", async (c) => {
    const db = c.env.DB;
    const names = await tableNames(db);
    const counts = await db.batch(names.map((n) => db.prepare(`SELECT COUNT(*) AS n FROM "${n}"`)));
    const tables = names.map((name, i) => ({ name, rows: (counts[i]!.results[0] as { n: number }).n }));
    if (c.req.query("start") === "1") {
      await insertEventStmt(db, { type: "backup.downloaded", contactId: null, data: { by: c.get("user").email, tables: tables.length } }).run();
    }
    return c.json({ tables, createdAt: new Date().toISOString() });
  });

  /** Automatische Sicherung: Einstellungen, Stand und vorhandene Sicherungen (neueste zuerst). */
  app.get("/auto", async (c) => {
    const state = await loadBackupState(c.env.DB);
    const pins = await loadBackupPins(c.env.DB);
    const bucket = c.env.BACKUPS;
    const backups: { id: string; complete: boolean; trigger?: string; finishedAt?: string; rows?: number; bytes?: number; tables?: number; pinned?: PinInfo | null }[] = [];
    if (bucket) {
      for (const id of (await listBackupIds(bucket)).slice(0, 200)) {
        if (id === state.run?.id) continue;
        const m = await readManifest(bucket, id);
        const pinned = pins[id] ?? null;
        backups.push(m ? { id, complete: true, trigger: m.trigger, finishedAt: m.finishedAt, rows: m.rows, bytes: m.bytes, tables: m.tables.length, pinned } : { id, complete: false, pinned });
      }
    }
    const run = state.run ? { id: state.run.id, trigger: state.run.trigger, startedAt: state.run.startedAt, tablesDone: state.run.tableIdx, tablesTotal: state.run.tables.length, rows: state.run.rows } : null;
    return c.json({
      available: Boolean(bucket),
      enabled: state.enabled,
      retentionDays: state.retentionDays,
      hour: BACKUP_HOUR,
      limits: RETENTION_LIMITS,
      pinnedCount: Object.keys(pins).length,
      maxPinned: MAX_PINNED,
      pinNoteMax: PIN_NOTE_MAX,
      last: state.last,
      lastError: state.lastError,
      run,
      backups,
    });
  });

  app.put("/auto", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { enabled?: unknown; retentionDays?: unknown } | null;
    if (!body) return c.json({ error: "invalid_json" }, 400);
    const state = await loadBackupState(c.env.DB);
    if (typeof body.enabled === "boolean") state.enabled = body.enabled;
    if (body.retentionDays !== undefined) {
      const d = Number(body.retentionDays);
      if (!Number.isInteger(d) || d < RETENTION_LIMITS.min || d > RETENTION_LIMITS.max) return c.json({ error: "invalid_retention" }, 400);
      state.retentionDays = d;
    }
    await saveBackupState(c.env.DB, state, c.get("user").email);
    return c.json({ ok: true });
  });

  /** Jetzt sichern (läuft im Minuten-Takt; die Seite treibt sie mit /auto/step zusätzlich voran). */
  app.post("/auto/run", async (c) => {
    if (!c.env.BACKUPS) return c.json({ error: "backup_bucket_missing" }, 503);
    const ok = await startBackup(c.env, "manual", c.get("user").email);
    if (!ok) return c.json({ error: "backup_running" }, 409);
    return c.json({ ok: true });
  });

  /** Ein Schritt der laufenden Sicherung (geöffnete Seite, damit man nicht auf den Takt warten muss). */
  app.post("/auto/step", async (c) => {
    if (!c.env.BACKUPS) return c.json({ error: "backup_bucket_missing" }, 503);
    const state = await loadBackupState(c.env.DB);
    if (!state.run) return c.json({ result: "idle" });
    return c.json({ result: await runBackupTick(c.env) });
  });

  app.get("/auto/:id/manifest", async (c) => {
    const id = c.req.param("id");
    if (!c.env.BACKUPS || !isBackupId(id)) return c.json({ error: "not_found" }, 404);
    const m = await readManifest(c.env.BACKUPS, id);
    if (!m) return c.json({ error: "not_found" }, 404);
    if (c.req.query("start") === "1") {
      await insertEventStmt(c.env.DB, { type: "backup.downloaded", contactId: null, data: { by: c.get("user").email, backup: id } }).run();
    }
    return c.json(m);
  });

  app.get("/auto/:id/part", async (c) => {
    const id = c.req.param("id");
    const table = c.req.query("table") ?? "";
    const part = Number.parseInt(c.req.query("part") ?? "", 10);
    if (!c.env.BACKUPS || !isBackupId(id) || !/^[a-z_][a-z0-9_]*$/.test(table) || !Number.isInteger(part) || part < 0) return c.json({ error: "not_found" }, 404);
    const rows = await readPart(c.env.BACKUPS, id, table, part);
    if (!rows) return c.json({ error: "not_found" }, 404);
    return c.json({ rows });
  });

  /** Sicherung dauerhaft behalten bzw. Markierung entfernen ({pinned, note}). */
  app.put("/auto/:id/pin", async (c) => {
    const id = c.req.param("id");
    if (!c.env.BACKUPS || !isBackupId(id)) return c.json({ error: "not_found" }, 404);
    const body = (await c.req.json().catch(() => null)) as { pinned?: unknown; note?: unknown } | null;
    if (!body || typeof body.pinned !== "boolean") return c.json({ error: "invalid_json" }, 400);
    const pinned = await loadBackupPins(c.env.DB);
    const by = c.get("user").email;
    if (body.pinned) {
      if (!(await readManifest(c.env.BACKUPS, id))) return c.json({ error: "backup_incomplete" }, 409);
      if (!pinned[id] && Object.keys(pinned).length >= MAX_PINNED) return c.json({ error: "too_many_pinned" }, 409);
      const note = typeof body.note === "string" ? body.note.replace(/\s+/g, " ").trim().slice(0, PIN_NOTE_MAX) : pinned[id]?.note ?? "";
      pinned[id] = { at: pinned[id]?.at ?? new Date().toISOString(), by: pinned[id]?.by ?? by, note };
    } else {
      delete pinned[id];
    }
    await saveBackupPins(c.env.DB, pinned, by);
    await insertEventStmt(c.env.DB, { type: body.pinned ? "backup.pinned" : "backup.unpinned", contactId: null, data: { by, backup: id } }).run();
    return c.json({ ok: true, pinned: pinned[id] ?? null });
  });

  app.delete("/auto/:id", async (c) => {
    const id = c.req.param("id");
    if (!c.env.BACKUPS || !isBackupId(id)) return c.json({ error: "not_found" }, 404);
    const state = await loadBackupState(c.env.DB);
    if (state.run?.id === id) return c.json({ error: "backup_running" }, 409);
    if ((await loadBackupPins(c.env.DB))[id]) return c.json({ error: "backup_pinned" }, 409);
    const files = await deleteBackup(c.env.BACKUPS, id);
    if (state.last?.id === id) {
      state.last = null;
      await saveBackupState(c.env.DB, state);
    }
    await insertEventStmt(c.env.DB, { type: "backup.deleted", contactId: null, data: { by: c.get("user").email, backup: id, files } }).run();
    return c.json({ ok: true, files });
  });

  /** Eine Seite einer Tabelle, geordnet nach rowid. */
  app.get("/:table", async (c) => {
    const db = c.env.DB;
    const table = c.req.param("table");
    if (!(await tableNames(db)).includes(table)) return c.json({ error: "unknown_table" }, 404);
    const after = Number.parseInt(c.req.query("after") ?? "0", 10) || 0;
    const limit = SMALL_PAGES.has(table) ? 25 : 500;
    const r = await db.prepare(`SELECT rowid AS _rowid, * FROM "${table}" WHERE rowid > ? ORDER BY rowid LIMIT ?`).bind(after, limit).all<Record<string, unknown>>();
    const rows = r.results;
    const last = rows.length ? Number(rows[rows.length - 1]!._rowid) : after;
    for (const row of rows) delete row._rowid;
    return c.json({ rows, next: rows.length === limit ? last : null });
  });

  return app;
}
