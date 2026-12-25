import { loadTimeline } from "../contacts/timeline.js";
import { LIFECYCLE_STAGES } from "@pv/shared";
import { Hono } from "hono";
import { contactGridInfo } from "../enrichment/grid.js";
import { germanPostalCode } from "../enrichment/engine.js";
import { loadScoringSettings, scoreBreakdown } from "../scoring/engine.js";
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
const CONTACT_STATUSES = new Set(["none", "pending", "subscribed", "unsubscribed", "bounced", "complained"]);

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
    const status = c.req.query("status") ?? "";
    if (status) {
      if (!CONTACT_STATUSES.has(status)) return c.json({ error: "invalid_status" }, 400);
      where.push("status = ?");
      binds.push(status);
    }
    const scope = c.req.query("scope") ?? "";
    if (scope === "crm") where.push("photovate_id IS NOT NULL");
    else if (scope === "local") where.push("photovate_id IS NULL");
    const level = c.req.query("level") ?? "";
    if (level === "hot") where.push("score_level = 'hot'");
    else if (level === "warm") where.push("score_level IN ('hot', 'warm')");
    const grid = c.req.query("grid") ?? "";
    if (grid) {
      if (!/^SNB\d{6,20}$/.test(grid)) return c.json({ error: "invalid_grid_operator" }, 400);
      where.push("grid_operator_id = ?");
      binds.push(grid);
    }
    const plz = c.req.query("plz") ?? "";
    if (plz) {
      if (!/^\d{5}$/.test(plz)) return c.json({ error: "invalid_postal_code" }, 400);
      where.push("postal_code = ?");
      binds.push(plz);
    }
    const plants = c.req.query("plants") ?? "";
    if (plants) {
      if (plants !== "linked" && plants !== "suggested") return c.json({ error: "invalid_plants" }, 400);
      where.push(`id IN (SELECT contact_id FROM contact_plants WHERE status = ?)`);
      binds.push(plants);
    }
    const stage = c.req.query("stage") ?? "";
    if (stage) {
      if (!(LIFECYCLE_STAGES as readonly string[]).includes(stage)) return c.json({ error: "invalid_stage" }, 400);
      where.push("lifecycle_stage = ?");
      binds.push(stage);
    }
    const order = c.req.query("sort") === "score" ? "score DESC, " : "";
    const whereSql = `WHERE ${where.join(" AND ")}`;

    const [rows, total] = await Promise.all([
      c.env.DB.prepare(
        `SELECT id, photovate_id, first_name, last_name, company, email, phone, postal_code, city, status,
                crm_newsletter_flag, crm_archived, crm_deleted_at, crm_updated_at, score, score_level, lifecycle_stage
         FROM contacts ${whereSql}
         ORDER BY ${order}coalesce(last_name, company, email, '') COLLATE NOCASE, id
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

  /** Ein Kontakt mit Verlauf: Einwilligungen, Projekte, Mails, Leads, Merkmale (nur für das Team, nichts davon nach außen). */
  app.get("/contacts/:id", async (c) => {
    const db = c.env.DB;
    const id = c.req.param("id");
    const contact = await db
      .prepare(
        `SELECT id, photovate_id, first_name, last_name, company, email, phone, street, postal_code, city, country, status, source,
                attributes, crm_newsletter_flag, crm_archived, crm_deleted_at, crm_updated_at, created_at, updated_at,
                score, score_level, score_hot_at, score_updated_at,
                lifecycle_stage, first_channel, first_seen_at, last_activity_at, email_type, phone_type, enrichment, enriched_at,
                geo_district, geo_state, distance_km, drive_km, drive_min, grid_operator_id, grid_operator_share, grid_operator_manual,
                marketing_basis, marketing_basis_at, marketing_basis_by, energy_type, energy_type_secondary, energy_data, energy_at
         FROM contacts WHERE id = ?`,
      )
      .bind(id)
      .first<Record<string, unknown> & { email: string | null; attributes: string }>();
    if (!contact) return c.json({ error: "not_found" }, 404);
    const [consents, deals, messages, leads, tags, suppression, automations] = await db.batch([
      db
        .prepare(
          `SELECT action, method, source, occurred_at, details FROM consents
           WHERE contact_id = ? AND channel = 'email' ORDER BY occurred_at DESC LIMIT 20`,
        )
        .bind(id),
      db
        .prepare(
          `SELECT d.deal_number, d.amount, d.archived, d.crm_created_at, d.status_changed_at,
                  (SELECT name FROM crm_lookups l WHERE l.kind = 'deal_status' AND l.external_id = d.status_id) AS status_name,
                  (SELECT name FROM crm_lookups l WHERE l.kind = 'project_type' AND l.external_id = d.project_type_id) AS project_type
           FROM crm_deals d WHERE d.contact_id = ? AND d.crm_deleted_at IS NULL ORDER BY coalesce(d.crm_created_at, d.created_at) DESC LIMIT 20`,
        )
        .bind(id),
      db
        .prepare(
          `SELECT m.kind, m.status, m.subject, m.sent_at, m.created_at, m.error, m.opened_at, m.clicked_at, c.name AS campaign_name
           FROM messages m LEFT JOIN campaigns c ON c.id = m.campaign_id
           WHERE m.contact_id = ? ORDER BY m.created_at DESC LIMIT 20`,
        )
        .bind(id),
      db
        .prepare(
          `SELECT source, form_name, campaign_name, campaign_id, click_id_type, is_test, received_at FROM leads
           WHERE contact_id = ? ORDER BY received_at DESC LIMIT 20`,
        )
        .bind(id),
      db.prepare(`SELECT t.name FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.contact_id = ? ORDER BY t.name`).bind(id),
      db.prepare(`SELECT reason, created_at FROM suppressions WHERE channel = 'email' AND address = ?`).bind(contact.email ?? ""),
      db
        .prepare(
          `SELECT a.id AS automation_id, a.name, r.status, r.started_at, r.finished_at, r.next_run_at, r.error, r.is_test
           FROM automation_runs r JOIN automations a ON a.id = r.automation_id
           WHERE r.contact_id = ? ORDER BY r.started_at DESC LIMIT 20`,
        )
        .bind(id),
    ]);
    let crmTags: string[] = [];
    try {
      const a = JSON.parse(contact.attributes) as { crm?: { tags?: unknown } };
      if (Array.isArray(a.crm?.tags)) crmTags = a.crm.tags.filter((t): t is string => typeof t === "string");
    } catch {
      /* Attribute unlesbar – nicht anzeigen */
    }
    const { attributes: _attributes, enrichment: enrichmentRaw, ...rest } = contact;
    let enrichment: unknown = {};
    try {
      enrichment = JSON.parse(String(enrichmentRaw ?? "{}"));
    } catch {
      enrichment = {};
    }
    const scoring = await loadScoringSettings(db);
    const breakdown = await scoreBreakdown(db, id, scoring);
    const grid = await contactGridInfo(db, {
      grid_operator_id: (contact.grid_operator_id as string | null) ?? null,
      grid_operator_share: (contact.grid_operator_share as number | null) ?? null,
      grid_operator_manual: Number(contact.grid_operator_manual ?? 0),
      plz: germanPostalCode(contact.postal_code as string | null, contact.country as string | null),
      city: (contact.city as string | null) ?? null,
    });
    return c.json({
      grid,
      enrichment,
      scoring: { enabled: scoring.enabled, windowDays: scoring.windowDays, warm: scoring.warm, hot: scoring.hot, breakdown },
      contact: rest,
      crmTags,
      tags: (tags!.results as { name: string }[]).map((t) => t.name),
      suppression: suppression!.results[0] ?? null,
      consents: (consents!.results as { details: string | null }[]).map(({ details, ...r }) => {
        let d: Record<string, unknown> = {};
        try {
          d = details ? (JSON.parse(details) as Record<string, unknown>) : {};
        } catch {
          d = {};
        }
        // Nur die für das Team lesbaren Angaben (keine IP/UA).
        return { ...r, evidence: typeof d.evidence === "string" ? d.evidence : null, textVersion: typeof d.textVersion === "string" ? d.textVersion : null };
      }),
      deals: deals!.results,
      messages: messages!.results,
      leads: leads!.results,
      automations: automations!.results,
    });
  });

  /** Gemeinsamer Verlauf des Kontakts (Zeitleiste), seitenweise über ?before=<Zeitpunkt>. */
  app.get("/contacts/:id/timeline", async (c) => {
    const limit = Number.parseInt(c.req.query("limit") ?? "", 10);
    const page = await loadTimeline(c.env.DB, c.req.param("id"), {
      before: c.req.query("before") ?? null,
      limit: Number.isFinite(limit) ? limit : undefined,
    });
    if (!page) return c.json({ error: "not_found" }, 404);
    return c.json(page);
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
