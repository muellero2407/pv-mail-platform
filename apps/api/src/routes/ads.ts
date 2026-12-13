import { Hono } from "hono";
import {
  CHANGES_PER_HOUR,
  executeChange,
  fetchLiveCampaign,
  fmtMoney,
  planChange,
  signChangeToken,
  stillMatches,
  tokenHash,
  validCampaignId,
  verifyChangeToken,
  type ChangeAction,
} from "../ads/control.js";
import {
  cleanConversionSettings,
  listGoogleUploadActions,
  loadConversionSettings,
  saveConversionSettings,
  testGoogleConversions,
} from "../ads/conversions.js";
import { adsReport } from "../ads/report.js";
import { addDays, berlinDate, fetchAccountInfo, platformConfigured, syncAdAccount, type AdAccountRow } from "../ads/sync.js";
import { googleCustomerId } from "../ads/google.js";
import { metaAccountId } from "../ads/meta.js";
import { AdsApiError, type AdPlatform, type FetchLike } from "../ads/types.js";
import { newId } from "../lib/ids.js";
import type { AppDeps, AppEnv } from "../types.js";

/** Werbe-Cockpit: Konten verwalten, Abruf, Auswertung (6a) und Kampagnen steuern nur nach Bestätigung (6b). */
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

  // -------------------------------------------------------------------------
  // 6b Steuerung: live lesen → prüfen (Bestätigungs-Token) → ausführen
  // -------------------------------------------------------------------------
  const isAction = (a: unknown): a is ChangeAction => a === "pause" || a === "enable" || a === "budget";
  const errorJson = (e: unknown) => {
    if (e instanceof AdsApiError) return { body: { error: "platform_error", message: e.message }, status: (e.status === 400 || e.status === 404 || e.status === 409 || e.status === 503 ? e.status : 502) as 400 | 404 | 409 | 502 | 503 };
    return { body: { error: "failed", message: e instanceof Error ? e.message.slice(0, 200) : "Fehler" }, status: 502 as const };
  };
  /** Konto zur Kampagne: das Konto, unter dem die Kampagne zuletzt Kennzahlen hatte. */
  const accountFor = (db: D1Database, platform: AdPlatform, campaignId: string) =>
    db
      .prepare(
        `SELECT a.* FROM ad_accounts a JOIN ad_campaign_stats s ON s.ad_account_id = a.id
         WHERE s.platform = ? AND s.campaign_id = ? ORDER BY s.date DESC LIMIT 1`,
      )
      .bind(platform, campaignId)
      .first<AdAccountRow>();
  const amountLabel = (act: ChangeAction, v: string, currency: string) =>
    act === "budget" ? fmtMoney(Number(v), currency) : v === "active" ? "aktiv" : v === "paused" ? "pausiert" : v;

  app.get("/campaigns/:platform/:campaignId", async (c) => {
    const platform = c.req.param("platform");
    const campaignId = c.req.param("campaignId");
    if (!isPlatform(platform) || !validCampaignId(platform, campaignId)) return c.json({ error: "invalid" }, 400);
    const account = await accountFor(c.env.DB, platform, campaignId);
    if (!account) return c.json({ error: "not_found", message: "Kampagne ist keinem verbundenen Werbekonto zugeordnet." }, 404);
    try {
      const live = await fetchLiveCampaign(c.env, account, campaignId, fetchFn());
      return c.json({ live, account: { id: account.id, name: account.name, external_id: account.external_id } });
    } catch (e) {
      const r = errorJson(e);
      return c.json(r.body, r.status);
    }
  });

  /** Änderung prüfen lassen (Plattform: validate_only) und Bestätigungs-Token ausstellen. Ändert nichts. */
  app.post("/campaigns/:platform/:campaignId/preview", async (c) => {
    const platform = c.req.param("platform");
    const campaignId = c.req.param("campaignId");
    if (!isPlatform(platform) || !validCampaignId(platform, campaignId)) return c.json({ error: "invalid" }, 400);
    const body = await c.req.json<{ action?: unknown; dailyBudget?: unknown }>().catch(() => ({}) as Record<string, unknown>);
    if (!isAction(body.action)) return c.json({ error: "invalid_action" }, 400);
    const account = await accountFor(c.env.DB, platform, campaignId);
    if (!account) return c.json({ error: "not_found", message: "Kampagne ist keinem verbundenen Werbekonto zugeordnet." }, 404);
    try {
      const live = await fetchLiveCampaign(c.env, account, campaignId, fetchFn());
      const change = planChange(live, body.action, typeof body.dailyBudget === "number" ? body.dailyBudget : undefined);
      await executeChange(c.env, account, live, change, true, fetchFn());
      const token = await signChangeToken(c.env.UNSUBSCRIBE_SECRET ?? "", live, change);
      return c.json({
        token,
        change: { action: change.action, from: amountLabel(change.action, change.from, live.currency), to: amountLabel(change.action, change.to, live.currency), warnings: change.warnings },
        live,
      });
    } catch (e) {
      const r = errorJson(e);
      return c.json(r.body, r.status);
    }
  });

  /** Bestätigte Änderung ausführen: Token gültig, nicht verbraucht, Ausgangszustand unverändert. */
  app.post("/changes/apply", async (c) => {
    const body = await c.req.json<{ token?: unknown; confirm?: unknown }>().catch(() => ({}) as Record<string, unknown>);
    if (body.confirm !== true || typeof body.token !== "string") return c.json({ error: "confirm_required" }, 400);
    const p = await verifyChangeToken(c.env.UNSUBSCRIBE_SECRET ?? "", body.token).catch(() => null);
    if (!p) return c.json({ error: "token_invalid", message: "Die Bestätigung ist abgelaufen oder ungültig – bitte erneut prüfen." }, 400);
    const db = c.env.DB;
    const account = await db.prepare(`SELECT * FROM ad_accounts WHERE id = ?`).bind(p.acc).first<AdAccountRow>();
    if (!account) return c.json({ error: "not_found" }, 404);
    const now = new Date();
    const hourAgo = new Date(now.getTime() - 3_600_000).toISOString();
    const recent = await db.prepare(`SELECT count(*) AS n FROM ad_changes WHERE created_at >= ? AND status != 'failed'`).bind(hourAgo).first<{ n: number }>();
    if ((recent?.n ?? 0) >= CHANGES_PER_HOUR) return c.json({ error: "rate_limited", message: `Höchstens ${CHANGES_PER_HOUR} Änderungen je Stunde.` }, 429);
    const id = newId();
    const currency = account.currency ?? "EUR";
    const inserted = await db
      .prepare(
        `INSERT INTO ad_changes (id, ad_account_id, platform, campaign_id, campaign_name, action, old_value, new_value, status, token_hash, requested_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?) ON CONFLICT (token_hash) DO NOTHING`,
      )
      .bind(id, account.id, account.platform, p.cid, p.name, p.act, amountLabel(p.act, p.from, currency), amountLabel(p.act, p.to, currency), await tokenHash(body.token), c.get("user").email, now.toISOString())
      .run();
    if (!inserted.meta.changes) return c.json({ error: "already_applied", message: "Diese Änderung wurde bereits ausgeführt." }, 409);
    const finish = (status: "done" | "failed", error: string | null) =>
      db.prepare(`UPDATE ad_changes SET status = ?, error = ?, finished_at = ? WHERE id = ?`).bind(status, error, new Date().toISOString(), id).run();
    try {
      const live = await fetchLiveCampaign(c.env, account, p.cid, fetchFn());
      if (!stillMatches(live, p)) {
        await finish("failed", "Zustand hat sich seit der Prüfung geändert");
        return c.json({ error: "state_changed", message: "Die Kampagne wurde inzwischen anderweitig geändert – bitte neu laden und erneut prüfen." }, 409);
      }
      await executeChange(c.env, account, live, { action: p.act, from: p.from, to: p.to, newMicros: p.micros, warnings: [] }, false, fetchFn());
      await finish("done", null);
      if (p.act !== "budget") {
        await db
          .prepare(`UPDATE ad_campaign_stats SET campaign_status = ? WHERE platform = ? AND campaign_id = ? AND date = (SELECT max(date) FROM ad_campaign_stats WHERE platform = ? AND campaign_id = ?)`)
          .bind(p.act === "pause" ? "pausiert" : "aktiv", account.platform, p.cid, account.platform, p.cid)
          .run();
      }
      return c.json({ ok: true, id });
    } catch (e) {
      const r = errorJson(e);
      await finish("failed", r.body.message);
      return c.json(r.body, r.status);
    }
  });

  app.get("/changes", async (c) => {
    const rows = await c.env.DB.prepare(
      `SELECT id, platform, campaign_id, campaign_name, action, old_value, new_value, status, error, requested_by, created_at FROM ad_changes ORDER BY created_at DESC LIMIT 50`,
    ).all();
    return c.json({ items: rows.results });
  });

  // -------------------------------------------------------------------------
  // 6c Conversions zurückmelden (nur Klick-/Lead-Kennungen, keine Personendaten)
  // -------------------------------------------------------------------------
  app.get("/conversions", async (c) => {
    const db = c.env.DB;
    const settings = await loadConversionSettings(db);
    const items = await db
      .prepare(
        `SELECT c.id, c.platform, c.stage, c.identifier_type, c.event_time, c.value, c.currency, c.status, c.attempts, c.last_error, c.created_at, c.sent_at,
           d.deal_number FROM ad_conversions c LEFT JOIN crm_deals d ON d.id = c.deal_id ORDER BY c.created_at DESC LIMIT 100`,
      )
      .all();
    const counts = await db
      .prepare(`SELECT platform, status, count(*) AS n FROM ad_conversions WHERE created_at >= ? GROUP BY platform, status`)
      .bind(new Date(Date.now() - 30 * 86_400_000).toISOString())
      .all<{ platform: string; status: string; n: number }>();
    const accounts = await db.prepare(`SELECT id, platform, name, external_id FROM ad_accounts ORDER BY platform, name`).all();
    const attribution = await db.prepare(`SELECT value FROM settings WHERE key = 'attribution'`).first<{ value: string }>();
    let orderStatusConfigured = false;
    try {
      orderStatusConfigured = ((JSON.parse(attribution?.value ?? "{}") as { orderStatusIds?: unknown[] }).orderStatusIds ?? []).length > 0;
    } catch {
      /* leer */
    }
    return c.json({
      settings,
      items: items.results,
      counts: counts.results,
      accounts: accounts.results,
      orderStatusConfigured,
      configured: { google_ads: platformConfigured(c.env, "google_ads"), meta: platformConfigured(c.env, "meta") },
    });
  });

  app.put("/conversions/settings", async (c) => {
    const body = await c.req.json<unknown>().catch(() => null);
    const s = cleanConversionSettings(body);
    if (s.google.accountId) {
      const a = await c.env.DB.prepare(`SELECT id FROM ad_accounts WHERE id = ? AND platform = 'google_ads'`).bind(s.google.accountId).first();
      if (!a) return c.json({ error: "invalid_account" }, 400);
    }
    if (s.google.enabled && (!s.google.accountId || !Object.keys(s.google.actions).length))
      return c.json({ error: "google_incomplete", message: "Für Google bitte Konto und mindestens eine Conversion-Aktion wählen." }, 400);
    if (s.meta.enabled && !s.meta.datasetId) return c.json({ error: "meta_incomplete", message: "Für Meta bitte die Datensatz-ID (Pixel-ID) eintragen." }, 400);
    await saveConversionSettings(c.env.DB, s, c.get("user").email, new Date().toISOString());
    return c.json({ ok: true, settings: s });
  });

  app.get("/conversions/google-actions", async (c) => {
    const account = await c.env.DB.prepare(`SELECT * FROM ad_accounts WHERE id = ? AND platform = 'google_ads'`).bind(c.req.query("account") ?? "").first<AdAccountRow>();
    if (!account) return c.json({ error: "not_found" }, 404);
    try {
      return c.json({ items: await listGoogleUploadActions(c.env, account, fetchFn()) });
    } catch (e) {
      const r = errorJson(e);
      return c.json(r.body, r.status);
    }
  });

  /** Google-Verbindung prüfen (validateOnly, nichts wird übertragen). */
  app.post("/conversions/test-google", async (c) => {
    try {
      await testGoogleConversions(c.env, await loadConversionSettings(c.env.DB), fetchFn());
      return c.json({ ok: true });
    } catch (e) {
      const r = errorJson(e);
      return c.json(r.body, r.status);
    }
  });

  /** Fehlgeschlagene Meldung erneut versuchen. */
  app.post("/conversions/:id/retry", async (c) => {
    const r = await c.env.DB.prepare(`UPDATE ad_conversions SET status = 'pending', attempts = 0, next_attempt_at = NULL WHERE id = ? AND status = 'failed'`).bind(c.req.param("id")).run();
    return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
  });

  return app;
}
