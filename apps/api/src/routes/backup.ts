import { Hono } from "hono";
import { insertEventStmt } from "../lib/events.js";
import type { AppEnv } from "../types.js";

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
