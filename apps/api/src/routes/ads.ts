import { Hono } from "hono";
import { adsReport } from "../ads/report.js";
import { addDays, berlinDate, fetchAccountInfo, platformConfigured, syncAdAccount, type AdAccountRow } from "../ads/sync.js";
import { googleCustomerId } from "../ads/google.js";
import { metaAccountId } from "../ads/meta.js";
import { AdsApiError, type AdPlatform, type FetchLike } from "../ads/types.js";
import { newId } from "../lib/ids.js";
import type { AppDeps, AppEnv } from "../types.js";

/** Werbe-Cockpit (Phase 6a): Konten verwalten (nur lesender Zugriff auf Google/Meta), Abruf, Auswertung. */
export function adsRoutes(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const fetchFn = (): FetchLike | undefined => deps.adsFetch;
  const isPlatform = (p: unknown): p is AdPlatform => p === "google_ads" || p === "meta";
  const isDate = (s: string | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

  app.get("/accounts", async (c) => {
    const rows = await c.env.DB.prepare(
      `SELECT a.*, (SELECT max(date) FROM ad_campaign_stats s WHERE s.ad_account_id = a.id) AS last_date,
         (SELECT count(DISTINCT campaign_id) FROM ad_campaign_stats s WHERE s.ad_account_id = a.id) AS campaigns
       FROM ad_accounts a ORDER BY a.platform, a.name`,
    ).all<AdAccountRow & { last_date: string | null; campaigns: number }>();
    return c.json({
      items: rows.results.map(({ locked_until, ...r }) => ({ ...r, syncing: !!locked_until && locked_until > new Date().toISOString() })),
      configured: { google_ads: platformConfigured(c.env, "google_ads"), meta: platformConfigured(c.env, "meta") },
    });
  });

  /** Konto hinzufügen: erst Verbindung prüfen (Name/Währung abrufen), dann speichern. */
  app.post("/accounts", async (c) => {
    const body = await c.req.json<{ platform?: unknown; externalId?: unknown; loginCustomerId?: unknown }>().catch(() => ({}) as Record<string, unknown>);
    if (!isPlatform(body.platform)) return c.json({ error: "invalid_platform" }, 400);
    const raw = typeof body.externalId === "string" ? body.externalId : "";
    const externalId = body.platform === "meta" ? metaAccountId(raw) : googleCustomerId(raw);
    if (!externalId) return c.json({ error: "invalid_account_id" }, 400);
    let login: string | null = null;
    if (body.platform === "google_ads" && typeof body.loginCustomerId === "string" && body.loginCustomerId.trim()) {
      login = googleCustomerId(body.loginCustomerId);
      if (!login) return c.json({ error: "invalid_login_customer_id" }, 400);
    }
    if (!platformConfigured(c.env, body.platform)) return c.json({ error: "not_configured" }, 503);
    const exists = await c.env.DB.prepare(`SELECT id FROM ad_accounts WHERE platform = ? AND external_id = ?`).bind(body.platform, externalId).first();
    if (exists) return c.json({ error: "exists" }, 409);
    let info;
    try {
      info = await fetchAccountInfo(c.env, body.platform, externalId, login, fetchFn());
    } catch (e) {
      return c.json({ error: "connection_failed", message: e instanceof AdsApiError ? e.message : "Verbindung fehlgeschlagen" }, 502);
    }
    const id = newId();
    const now = new Date().toISOString();
    await c.env.DB.prepare(
      `INSERT INTO ad_accounts (id, platform, external_id, login_customer_id, name, currency, timezone, account_status, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    )
      .bind(id, body.platform, externalId, login, info.name, info.currency, info.timezone, info.status, now, now)
      .run();
    return c.json({ id, info });
  });

  app.put("/accounts/:id", async (c) => {
    const body = await c.req.json<{ active?: unknown }>().catch(() => ({}) as Record<string, unknown>);
    if (typeof body.active !== "boolean") return c.json({ error: "invalid" }, 400);
    const r = await c.env.DB.prepare(`UPDATE ad_accounts SET active = ?, updated_at = ? WHERE id = ?`).bind(body.active ? 1 : 0, new Date().toISOString(), c.req.param("id")).run();
    return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
  });

  /** Entfernen samt gespeicherter Kennzahlen (bei Google/Meta ändert sich nichts). */
  app.delete("/accounts/:id", async (c) => {
    const db = c.env.DB;
    const id = c.req.param("id");
    await db.batch([db.prepare(`DELETE FROM ad_campaign_stats WHERE ad_account_id = ?`).bind(id), db.prepare(`DELETE FROM ad_accounts WHERE id = ?`).bind(id)]);
    return c.json({ ok: true });
  });

  app.post("/accounts/:id/sync", async (c) => {
    const r = await syncAdAccount(c.env, c.req.param("id"), { fetchFn: fetchFn() });
    return r.ok ? c.json(r) : c.json({ error: "sync_failed", message: r.error }, 502);
  });

  app.get("/report", async (c) => {
    const today = berlinDate(new Date());
    const to = isDate(c.req.query("to")) ? c.req.query("to")! : today;
    const from = isDate(c.req.query("from")) ? c.req.query("from")! : addDays(to, -29);
    if (from > to || addDays(from, 400) < to) return c.json({ error: "invalid_range" }, 400);
    return c.json(await adsReport(c.env.DB, from, to));
  });

  return app;
}
