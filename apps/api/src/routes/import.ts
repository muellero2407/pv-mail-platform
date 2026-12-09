import { Hono } from "hono";
import { insertEventStmt } from "../lib/events.js";
import { newId } from "../lib/ids.js";
import { applyPlan, IMPORT_ACTIONS, planRows, sanitizeEvidence, sanitizeRows, type ImportAction, type PlannedRow } from "../import/hubspot.js";
import type { AppEnv } from "../types.js";

const SYSTEM = "hubspot";

type Counts = Partial<Record<ImportAction | "failed", number>>;

interface ImportJob {
  id: string;
  status: string;
  cursor: string | null;
}

/**
 * HubSpot-CSV-Import. Die Datei liest der Browser; hierher kommen nur schlanke Datensätze
 * in Blöcken (≤ 200 Zeilen je Aufruf, wegen der CPU-Grenze im Workers-Free-Tarif).
 *   POST /preview  – plant, schreibt nichts
 *   POST /start    – legt einen Import-Lauf an (Protokoll in sync_log)
 *   POST /commit   – plant neu und schreibt einen Block
 *   POST /finish   – schließt den Lauf ab
 *   GET  /history  – letzte Importe
 */
export function importRoutes() {
  const app = new Hono<AppEnv>();

  app.post("/hubspot/preview", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const rows = sanitizeRows(body.rows);
    if (!rows) return c.json({ error: "invalid_rows" }, 400);
    const opts = importOptions(body);
    if ("error" in opts) return c.json(opts, 400);
    const plan = await planRows(c.env.DB, rows, opts);
    return c.json({ results: summarize(plan), counts: countActions(plan) });
  });

  app.post("/hubspot/start", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const opts = importOptions(body);
    if ("error" in opts) return c.json(opts, 400);
    const running = await c.env.DB.prepare(`SELECT id FROM sync_log WHERE system = ? AND status = 'running' LIMIT 1`).bind(SYSTEM).first<{ id: string }>();
    if (running) return c.json({ error: "import_running", importId: running.id }, 409);

    const id = newId();
    const now = new Date().toISOString();
    const meta = {
      fileName: typeof body.fileName === "string" ? body.fileName.slice(0, 200) : null,
      total: typeof body.total === "number" ? body.total : null,
      includeNoConsent: opts.includeNoConsent,
      externalEvidence: opts.externalEvidence,
      counts: {} as Counts,
    };
    await c.env.DB.prepare(
      `INSERT INTO sync_log (id, system, direction, kind, status, cursor, started_at, triggered_by)
       VALUES (?, ?, 'inbound', 'csv_import', 'running', ?, ?, ?)`,
    )
      .bind(id, SYSTEM, JSON.stringify(meta), now, `admin:${c.get("user").email}`)
      .run();
    return c.json({ importId: id }, 201);
  });

  app.post("/hubspot/commit", async (c) => {
    const body = await c.req.json<{ importId?: unknown; rows?: unknown }>().catch(() => ({}) as Record<string, unknown>);
    const job = await loadRunning(c.env.DB, body.importId);
    if (!job) return c.json({ error: "import_not_running" }, 409);
    const rows = sanitizeRows(body.rows);
    if (!rows) return c.json({ error: "invalid_rows" }, 400);

    const meta = JSON.parse(job.cursor ?? "{}") as { includeNoConsent?: boolean; externalEvidence?: string | null; counts?: Counts };
    const now = new Date().toISOString();
    const opts = { includeNoConsent: meta.includeNoConsent === true, externalEvidence: meta.externalEvidence ?? null };
    const plan = await planRows(c.env.DB, rows, opts);
    const failed = await applyPlan(c.env.DB, plan, { importId: job.id, by: c.get("user").email, now, externalEvidence: opts.externalEvidence });

    const counts = countActions(plan);
    const total: Counts = { ...(meta.counts ?? {}) };
    for (const [k, v] of Object.entries(counts)) total[k as ImportAction] = (total[k as ImportAction] ?? 0) + (v ?? 0);
    total.failed = (total.failed ?? 0) + failed;
    await c.env.DB.prepare(
      `UPDATE sync_log SET cursor = ?, records_total = records_total + ?, records_ok = records_ok + ?, records_failed = records_failed + ?
       WHERE id = ?`,
    )
      .bind(JSON.stringify({ ...meta, counts: total }), rows.length, rows.length - failed, failed, job.id)
      .run();
    return c.json({ results: summarize(plan), counts, failed });
  });

  app.post("/hubspot/finish", async (c) => {
    const body = await c.req.json<{ importId?: unknown; aborted?: unknown }>().catch(() => ({}) as Record<string, unknown>);
    const job = await loadRunning(c.env.DB, body.importId);
    if (!job) return c.json({ error: "import_not_running" }, 409);
    const row = await c.env.DB.prepare(`SELECT records_failed FROM sync_log WHERE id = ?`).bind(job.id).first<{ records_failed: number }>();
    const status = body.aborted === true ? "failed" : (row?.records_failed ?? 0) > 0 ? "partial" : "success";
    const meta = JSON.parse(job.cursor ?? "{}") as { counts?: Counts };
    await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE sync_log SET status = ?, finished_at = ?, error = ? WHERE id = ?`).bind(
        status,
        new Date().toISOString(),
        body.aborted === true ? "Im Browser abgebrochen" : null,
        job.id,
      ),
      insertEventStmt(c.env.DB, { type: "import.hubspot.finished", data: { importId: job.id, status, counts: meta.counts ?? {}, by: c.get("user").email } }),
    ]);
    return c.json({ status, counts: meta.counts ?? {} });
  });

  app.get("/hubspot/history", async (c) => {
    const res = await c.env.DB.prepare(
      `SELECT id, status, records_total, records_ok, records_failed, cursor, error, started_at, finished_at, triggered_by
       FROM sync_log WHERE system = ? ORDER BY started_at DESC LIMIT 10`,
    )
      .bind(SYSTEM)
      .all<ImportJob & Record<string, unknown>>();
    return c.json({
      items: res.results.map(({ cursor, ...r }) => {
        const meta = JSON.parse(String(cursor ?? "{}")) as { fileName?: string; externalEvidence?: string | null; counts?: Counts };
        return { ...r, fileName: meta.fileName ?? null, externalEvidence: meta.externalEvidence ?? null, counts: meta.counts ?? {} };
      }),
    });
  });

  return app;
}

/** Optionen aus dem Anfrage-Body; ein angeforderter, aber zu kurzer Nachweis ist ein Fehler. */
function importOptions(body: Record<string, unknown>) {
  const wantsExternal = body.externalEvidence !== undefined && body.externalEvidence !== null && body.externalEvidence !== "";
  const externalEvidence = sanitizeEvidence(body.externalEvidence);
  if (wantsExternal && !externalEvidence) return { error: "evidence_too_short" as const };
  return { includeNoConsent: body.includeNoConsent === true, externalEvidence };
}

async function loadRunning(db: D1Database, importId: unknown): Promise<ImportJob | null> {
  if (typeof importId !== "string" || !importId) return null;
  return db
    .prepare(`SELECT id, status, cursor FROM sync_log WHERE id = ? AND system = ? AND status = 'running'`)
    .bind(importId, SYSTEM)
    .first<ImportJob>();
}

/** Je Zeile nur Zeilennummer, Aktion und Hinweis – die Daten kennt der Browser schon. */
function summarize(plan: PlannedRow[]) {
  return plan.map((p) => ({ line: p.row.line, action: p.action, ...(p.note ? { note: p.note } : {}) }));
}

function countActions(plan: PlannedRow[]): Counts {
  const counts: Counts = {};
  for (const a of IMPORT_ACTIONS) counts[a] = 0;
  for (const p of plan) counts[p.action] = (counts[p.action] ?? 0) + 1;
  return counts;
}
