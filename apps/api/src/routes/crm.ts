import { Hono } from "hono";
import { createPhotovateAdapter } from "../crm/photovate.js";
import { createPhotovateSync, photovateConfigured } from "../crm/run.js";
import type { JobKind } from "../crm/sync.js";
import {
  removeContacts,
  sanitizeIds,
  setWritebackExcluded,
  WRITEBACK_CATEGORIES,
  WRITEBACK_SOURCE_NAME,
  writebackCounts,
  writebackList,
  type WritebackCategory,
} from "../crm/writeback.js";
import type { AppDeps, AppEnv } from "../types.js";
import type { Env } from "../env.js";

const MAX_LIMIT = 100;

interface SyncLogRow {
  id: string;
  kind: string;
  status: string;
  records_total: number;
  records_ok: number;
  records_failed: number;
  cursor: string | null;
  error: string | null;
  started_at: string;
  finished_at: string | null;
  triggered_by: string | null;
}

/**
 * Admin-Seite „Photovate“: Status, Verbindungstest, „Jetzt abgleichen“, Kontaktliste (nur lesen).
 *
 * „Jetzt abgleichen“ startet einen Lauf; die geöffnete Seite ruft danach regelmäßig /sync/step auf
 * und treibt den Lauf so auch ohne Cron voran (eine Etappe je Aufruf wegen der CPU-Grenze).
 */
export function crmRoutes(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  const configured = (env: Env) => !!deps.crmAdapter || photovateConfigured(env);
  const sync = (env: Env) => createPhotovateSync(env, deps.crmAdapter?.(env));

  app.get("/status", async (c) => {
    const env = c.env;
    if (!configured(env)) return c.json({ configured: false, jobs: [], stats: null, lookups: [] });
    const system = sync(env).system;
    const db = env.DB;

    const [jobs, stats, deals, lookups] = await Promise.all([
      db
        .prepare(
          `SELECT id, kind, status, records_total, records_ok, records_failed, cursor, error, started_at, finished_at, triggered_by
           FROM sync_log WHERE system = ? ORDER BY started_at DESC LIMIT 10`,
        )
        .bind(system)
        .all<SyncLogRow>(),
      db
        .prepare(
          `SELECT COUNT(*) AS contacts,
                  SUM(email IS NOT NULL) AS with_email,
                  SUM(crm_archived = 1) AS archived,
                  SUM(crm_deleted_at IS NOT NULL) AS deleted,
                  SUM(crm_newsletter_flag = 1) AS newsletter_flag,
                  SUM(status = 'subscribed') AS subscribed
           FROM contacts WHERE photovate_id IS NOT NULL`,
        )
        .first<Record<string, number | null>>(),
      db.prepare(`SELECT COUNT(*) AS n FROM crm_deals WHERE crm_deleted_at IS NULL`).first<{ n: number }>(),
      db
        .prepare(
          `SELECT l.kind, l.external_id AS id, l.name,
                  CASE l.kind
                    WHEN 'deal_status' THEN (SELECT COUNT(*) FROM crm_deals d WHERE d.status_id = l.external_id AND d.crm_deleted_at IS NULL)
                    WHEN 'source' THEN (SELECT COUNT(*) FROM crm_deals d WHERE d.source_id = l.external_id AND d.crm_deleted_at IS NULL)
                    WHEN 'project_type' THEN (SELECT COUNT(*) FROM crm_deals d WHERE d.project_type_id = l.external_id AND d.crm_deleted_at IS NULL)
                    ELSE NULL
                  END AS deals
           FROM crm_lookups l WHERE l.system = ? ORDER BY l.kind, l.name`,
        )
        .bind(system)
        .all<{ kind: string; id: string; name: string; deals: number | null }>(),
    ]);

    const lastFull = jobs.results.find((j) => j.kind === "full" && (j.status === "success" || j.status === "partial"));
    return c.json({
      configured: true,
      jobs: jobs.results.map(({ cursor, ...j }) => ({ ...j, stage: stageOf(cursor) })),
      lastFullTotal: lastFull?.records_total ?? null,
      stats: {
        contacts: stats?.contacts ?? 0,
        withEmail: stats?.with_email ?? 0,
        archived: stats?.archived ?? 0,
        deleted: stats?.deleted ?? 0,
        newsletterFlag: stats?.newsletter_flag ?? 0,
        subscribed: stats?.subscribed ?? 0,
        deals: deals?.n ?? 0,
      },
      lookups: lookups.results,
    });
  });

  /** Verbindungstest: liest nur die Listen (Status, Quellen, Tags, Projektarten) – keine Personendaten. */
  app.post("/test", async (c) => {
    if (!configured(c.env)) return c.json({ ok: false, error: "not_configured" }, 400);
    const started = Date.now();
    try {
      const adapter = deps.crmAdapter?.(c.env) ?? createPhotovateAdapter(c.env);
      const l = await adapter.getLookups();
      return c.json({
        ok: true,
        ms: Date.now() - started,
        counts: { dealStatuses: l.dealStatuses.length, sources: l.sources.length, tags: l.tags.length, projectTypes: l.projectTypes.length },
      });
    } catch (e) {
      return c.json({ ok: false, ms: Date.now() - started, error: (e instanceof Error ? e.message : String(e)).slice(0, 300) }, 502);
    }
  });

  /** „Jetzt abgleichen“: startet einen Lauf (läuft schon einer, wird dieser fortgesetzt) und führt die erste Etappe aus. */
  app.post("/sync", async (c) => {
    if (!configured(c.env)) return c.json({ error: "not_configured" }, 400);
    const body = await c.req.json<{ kind?: string }>().catch(() => ({}) as { kind?: string });
    const kind: JobKind = body.kind === "incremental" ? "incremental" : "full";
    const s = sync(c.env);
    const jobId = await s.startJob(kind, `admin:${c.get("user").email}`);
    const result = await s.continueRunning();
    return c.json({ ...result, jobId }, 202);
  });

  /** Nächste Etappe eines laufenden Laufs (von der geöffneten Admin-Seite regelmäßig aufgerufen). */
  app.post("/sync/step", async (c) => {
    if (!configured(c.env)) return c.json({ error: "not_configured" }, 400);
    return c.json(await sync(c.env).continueRunning());
  });

  /** Aus Photovate übernommene Kontakte – nur lesen. */
  app.get("/contacts", async (c) => {
    const q = (c.req.query("q") ?? "").trim().toLowerCase();
    const limit = Math.min(Math.max(Number.parseInt(c.req.query("limit") ?? "50", 10) || 50, 1), MAX_LIMIT);
    const offset = Math.max(Number.parseInt(c.req.query("offset") ?? "0", 10) || 0, 0);

    // Alle Kontakte – auch solche, die es nur bei uns gibt (Formular, HubSpot), z. B. zum Testen/Löschen.
    const where = ["1 = 1"];
    const binds: unknown[] = [];
    if (q) {
      // instr statt LIKE: D1 begrenzt LIKE-Muster auf 50 Bytes, und Platzhalter müssen nicht maskiert werden.
      where.push(
        `(instr(lower(coalesce(email,'')), ?) > 0 OR instr(lower(coalesce(first_name,'') || ' ' || coalesce(last_name,'')), ?) > 0
          OR instr(lower(coalesce(company,'')), ?) > 0 OR instr(lower(coalesce(city,'')), ?) > 0)`,
      );
      binds.push(q, q, q, q);
    }
    const whereSql = `WHERE ${where.join(" AND ")}`;

    const [rows, total] = await Promise.all([
      c.env.DB.prepare(
        `SELECT id, photovate_id, first_name, last_name, company, email, phone, postal_code, city, status,
                crm_newsletter_flag, crm_archived, crm_deleted_at, crm_updated_at
         FROM contacts ${whereSql}
         ORDER BY coalesce(last_name, company, email, '') COLLATE NOCASE, id
         LIMIT ? OFFSET ?`,
      )
        .bind(...binds, limit, offset)
        .all(),
      c.env.DB.prepare(`SELECT COUNT(*) AS n FROM contacts ${whereSql}`)
        .bind(...binds)
        .first<{ n: number }>(),
    ]);
    return c.json({ items: rows.results, total: total?.n ?? 0, limit, offset });
  });

  /** Probelauf der Rückübertragung nach Photovate – liest nur, schreibt nichts. */
  app.get("/writeback", async (c) => {
    const category = (c.req.query("category") ?? "") as WritebackCategory | "";
    if (category && !(WRITEBACK_CATEGORIES as readonly string[]).includes(category)) return c.json({ error: "invalid_category" }, 400);
    const limit = Math.min(Math.max(Number.parseInt(c.req.query("limit") ?? "50", 10) || 50, 1), MAX_LIMIT);
    const offset = Math.max(Number.parseInt(c.req.query("offset") ?? "0", 10) || 0, 0);

    const [counts, source, list] = await Promise.all([
      writebackCounts(c.env.DB),
      c.env.DB.prepare(`SELECT external_id AS id, name FROM crm_lookups WHERE kind = 'source' AND name = ? LIMIT 1`)
        .bind(WRITEBACK_SOURCE_NAME)
        .first<{ id: string; name: string }>(),
      category ? writebackList(c.env.DB, category, limit, offset, c.req.query("q") ?? "") : Promise.resolve(null),
    ]);
    return c.json({ counts, source: source ?? null, sourceName: WRITEBACK_SOURCE_NAME, list });
  });

  /** Kontakte von der Rückübertragung ausschließen ({ ids, excluded: true }) bzw. wieder aufnehmen ({ excluded: false }). */
  app.post("/writeback/exclude", async (c) => {
    const body = await c.req.json<{ ids?: unknown; excluded?: unknown }>().catch(() => ({}) as { ids?: unknown; excluded?: unknown });
    const ids = sanitizeIds(body.ids);
    if (!ids || typeof body.excluded !== "boolean") return c.json({ error: "invalid_request" }, 400);
    const changed = await setWritebackExcluded(c.env.DB, ids, body.excluded, c.get("user").email, new Date().toISOString());
    return c.json({ changed });
  });

  /** Löschen: Kontakte nur bei uns werden gelöscht, bei Photovate-Kontakten nur die Einwilligung entfernt (keine Sperrliste). */
  app.post("/writeback/delete", async (c) => {
    const body = await c.req.json<{ ids?: unknown }>().catch(() => ({}) as { ids?: unknown });
    const ids = sanitizeIds(body.ids);
    if (!ids) return c.json({ error: "invalid_request" }, 400);
    return c.json(await removeContacts(c.env.DB, ids, c.get("user").email, new Date().toISOString()));
  });

  return app;
}

function stageOf(cursor: string | null): string | null {
  if (!cursor) return null;
  try {
    return (JSON.parse(cursor) as { stage?: string }).stage ?? null;
  } catch {
    return null;
  }
}
