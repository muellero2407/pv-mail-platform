/**
 * Werbe-Cockpit (Phase 6a): täglicher Abruf der Kennzahlen je Werbekonto.
 * Der Minuten-Takt prüft, ob ein aktives Konto fällig ist (ab ADS_SYNC_HOUR deutscher Zeit, ≥ 20 h seit letztem Erfolg)
 * und ruft dann EIN Konto ab (Free-Tarif). Abgerufen werden die letzten 30 Tage, weil Meta Werte bis 28 Tage
 * nachträglich ändert und Google Conversions nachmeldet. Nur lesend bei Google/Meta.
 */
import { berlinHourOf } from "../crm/sync.js";
import type { Env } from "../env.js";
import { newId } from "../lib/ids.js";
import { fetchGoogleAccount, fetchGoogleStats, googleAccessToken, parseServiceAccount } from "./google.js";
import { fetchMetaAccount, fetchMetaStats } from "./meta.js";
import { AdsApiError, cleanError, type AdAccountInfo, type AdPlatform, type AdStatRow, type FetchLike } from "./types.js";

export const SYNC_DAYS = 30;
const LOCK_MS = 5 * 60_000;
const RETRY_AFTER_ERROR_MS = 2 * 60 * 60_000;

export interface AdAccountRow {
  id: string;
  platform: AdPlatform;
  external_id: string;
  login_customer_id: string | null;
  name: string | null;
  currency: string | null;
  timezone: string | null;
  account_status: string | null;
  active: number;
  last_sync_at: string | null;
  last_attempt_at: string | null;
  last_error: string | null;
  locked_until: string | null;
}

export function platformConfigured(env: Env, platform: AdPlatform): boolean {
  return platform === "meta" ? !!env.META_ADS_ACCESS_TOKEN : !!parseServiceAccount(env.GOOGLE_ADS_SERVICE_ACCOUNT);
}

const defaultFetch: FetchLike = (input, init) => fetch(input, init);

/** Kalendertag in deutscher Zeit (YYYY-MM-DD). */
export function berlinDate(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Konto-Stammdaten abrufen (für „Verbindung prüfen“ und beim Hinzufügen). */
export async function fetchAccountInfo(env: Env, platform: AdPlatform, externalId: string, loginCustomerId: string | null, fetchFn: FetchLike = defaultFetch): Promise<AdAccountInfo> {
  if (platform === "meta") {
    if (!env.META_ADS_ACCESS_TOKEN) throw new AdsApiError("Meta: Secret META_ADS_ACCESS_TOKEN fehlt.", 503);
    return fetchMetaAccount(fetchFn, env.META_GRAPH_VERSION ?? "v27.0", env.META_ADS_ACCESS_TOKEN, externalId);
  }
  const sa = parseServiceAccount(env.GOOGLE_ADS_SERVICE_ACCOUNT);
  if (!sa) throw new AdsApiError("Google: Secret GOOGLE_ADS_SERVICE_ACCOUNT fehlt oder ist kein gültiges Dienstkonto-JSON.", 503);
  const token = await googleAccessToken(fetchFn, sa);
  return fetchGoogleAccount(fetchFn, env.GOOGLE_ADS_API_VERSION ?? "v26", token, externalId, loginCustomerId);
}

async function fetchStats(env: Env, a: AdAccountRow, since: string, until: string, fetchFn: FetchLike): Promise<{ info: AdAccountInfo | null; rows: AdStatRow[] }> {
  if (a.platform === "meta") {
    if (!env.META_ADS_ACCESS_TOKEN) throw new AdsApiError("Meta: Secret META_ADS_ACCESS_TOKEN fehlt.", 503);
    const v = env.META_GRAPH_VERSION ?? "v27.0";
    const info = await fetchMetaAccount(fetchFn, v, env.META_ADS_ACCESS_TOKEN, a.external_id);
    return { info, rows: await fetchMetaStats(fetchFn, v, env.META_ADS_ACCESS_TOKEN, a.external_id, since, until) };
  }
  const sa = parseServiceAccount(env.GOOGLE_ADS_SERVICE_ACCOUNT);
  if (!sa) throw new AdsApiError("Google: Secret GOOGLE_ADS_SERVICE_ACCOUNT fehlt oder ist kein gültiges Dienstkonto-JSON.", 503);
  const token = await googleAccessToken(fetchFn, sa);
  const v = env.GOOGLE_ADS_API_VERSION ?? "v26";
  const info = await fetchGoogleAccount(fetchFn, v, token, a.external_id, a.login_customer_id);
  return { info, rows: await fetchGoogleStats(fetchFn, v, token, a.external_id, a.login_customer_id, since, until) };
}

/** Ein Konto abrufen und die Tageswerte der letzten 30 Tage ersetzen. */
export async function syncAdAccount(env: Env, accountId: string, opts: { now?: Date; fetchFn?: FetchLike; force?: boolean } = {}): Promise<{ ok: boolean; rows: number; error?: string }> {
  const db = env.DB;
  const now = opts.now ?? new Date();
  const iso = now.toISOString();
  // Sperre, damit Takt und Knopf nicht gleichzeitig abrufen.
  const lock = await db
    .prepare(`UPDATE ad_accounts SET locked_until = ?, last_attempt_at = ? WHERE id = ? AND (locked_until IS NULL OR locked_until < ?)`)
    .bind(new Date(now.getTime() + LOCK_MS).toISOString(), iso, accountId, iso)
    .run();
  if (!lock.meta.changes) return { ok: false, rows: 0, error: "Abruf läuft bereits" };
  const a = await db.prepare(`SELECT * FROM ad_accounts WHERE id = ?`).bind(accountId).first<AdAccountRow>();
  if (!a) return { ok: false, rows: 0, error: "Konto nicht gefunden" };
  const until = berlinDate(now);
  const since = addDays(until, -(SYNC_DAYS - 1));
  try {
    const { info, rows } = await fetchStats(env, a, since, until, opts.fetchFn ?? defaultFetch);
    const stmts: D1PreparedStatement[] = [
      db.prepare(`DELETE FROM ad_campaign_stats WHERE ad_account_id = ? AND date >= ? AND date <= ?`).bind(a.id, since, until),
    ];
    for (const r of rows) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO ad_campaign_stats (id, ad_account_id, platform, campaign_id, campaign_name, campaign_status, date, impressions, clicks,
               cost_micros, conversions, conversions_value, leads, reach, raw, fetched_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (platform, campaign_id, date) DO UPDATE SET ad_account_id = excluded.ad_account_id, campaign_name = excluded.campaign_name,
               campaign_status = excluded.campaign_status, impressions = excluded.impressions, clicks = excluded.clicks, cost_micros = excluded.cost_micros,
               conversions = excluded.conversions, conversions_value = excluded.conversions_value, leads = excluded.leads, reach = excluded.reach,
               raw = excluded.raw, fetched_at = excluded.fetched_at`,
          )
          .bind(newId(), a.id, a.platform, r.campaignId, r.campaignName, r.campaignStatus, r.date, r.impressions, r.clicks, r.costMicros,
            r.conversions, r.conversionsValue, r.leads, r.reach, JSON.stringify(r.raw), iso),
      );
    }
    stmts.push(
      db
        .prepare(
          `UPDATE ad_accounts SET name = coalesce(?, name), currency = coalesce(?, currency), timezone = coalesce(?, timezone),
             account_status = coalesce(?, account_status), last_sync_at = ?, last_error = NULL, locked_until = NULL, updated_at = ? WHERE id = ?`,
        )
        .bind(info?.name ?? null, info?.currency ?? null, info?.timezone ?? null, info?.status ?? null, iso, iso, a.id),
    );
    for (let i = 0; i < stmts.length; i += 80) await db.batch(stmts.slice(i, i + 80));
    return { ok: true, rows: rows.length };
  } catch (e) {
    const msg = e instanceof AdsApiError ? e.message : cleanError(e instanceof Error ? e.message : String(e));
    await db.prepare(`UPDATE ad_accounts SET last_error = ?, locked_until = NULL, updated_at = ? WHERE id = ?`).bind(msg, iso, a.id).run();
    return { ok: false, rows: 0, error: msg };
  }
}

/** Minuten-Takt (nur Admin-Worker): höchstens ein fälliges Konto je Takt. */
export async function runAdsTick(env: Env, now = new Date(), fetchFn?: FetchLike): Promise<{ synced: string | null }> {
  if (env.WORKER_ROLE === "public") return { synced: null };
  const hour = Number.parseInt(env.ADS_SYNC_HOUR ?? "", 10);
  if (berlinHourOf(now) < (Number.isFinite(hour) && hour >= 0 && hour <= 23 ? hour : 6)) return { synced: null };
  const iso = now.toISOString();
  const dueBefore = new Date(now.getTime() - 20 * 60 * 60_000).toISOString();
  const retryBefore = new Date(now.getTime() - RETRY_AFTER_ERROR_MS).toISOString();
  const a = await env.DB.prepare(
    `SELECT id, platform FROM ad_accounts
     WHERE active = 1 AND (locked_until IS NULL OR locked_until < ?)
       AND (last_sync_at IS NULL OR last_sync_at < ?)
       AND (last_error IS NULL OR last_attempt_at IS NULL OR last_attempt_at < ?)
     ORDER BY coalesce(last_sync_at, '') LIMIT 5`,
  )
    .bind(iso, dueBefore, retryBefore)
    .all<{ id: string; platform: AdPlatform }>();
  const next = a.results.find((r) => platformConfigured(env, r.platform));
  if (!next) return { synced: null };
  await syncAdAccount(env, next.id, { now, fetchFn });
  return { synced: next.id };
}
