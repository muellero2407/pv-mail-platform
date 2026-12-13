/**
 * Google Ads API, geprüft am 2026-12-13 gegen developers.google.com/google-ads/api:
 * - Seit 2026-09-09 kein Developer-Token mehr; Zugang je Google-Cloud-Projekt (Stufe „Explorer“ für echte Konten).
 * - Empfohlen: Dienstkonto (docs/oauth/service-accounts), Zugriff im Google-Ads-Konto unter Verwaltung → Zugriff und Sicherheit.
 * - POST https://googleads.googleapis.com/v26/customers/<ID>/googleAds:search mit {"query", "page_token"}; Antwort {results[], nextPageToken};
 *   JSON-Felder in lowerCamelCase (rest/design/json-mappings); login-customer-id nur bei Zugriff über ein Verwaltungskonto.
 * - GAQL: campaign.id/name/status, segments.date BETWEEN …, metrics.impressions/clicks/cost_micros/conversions/conversions_value,
 *   customer.descriptive_name/currency_code/time_zone (fields/v26/*). Die API ist kostenlos (docs/oauth/cloud-project).
 * Dienstkonto-Anmeldung: signiertes JWT (RS256) → OAuth-Token-Endpunkt (Grant jwt-bearer), Scope …/auth/adwords.
 */
import { importPKCS8, SignJWT } from "jose";
import { AdsApiError, cleanError, num, type AdAccountInfo, type AdStatRow, type FetchLike } from "./types.js";

export const ADWORDS_SCOPE = "https://www.googleapis.com/auth/adwords";
export const DATAMANAGER_SCOPE = "https://www.googleapis.com/auth/datamanager";
const MAX_PAGES = 5;

export interface ServiceAccount {
  client_email: string;
  private_key: string;
  private_key_id?: string;
  token_uri?: string;
}

export function googleCustomerId(raw: string): string | null {
  const id = raw.replace(/[\s-]/g, "");
  return /^\d{10}$/.test(id) ? id : null;
}

export function parseServiceAccount(raw: string | undefined): ServiceAccount | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as Partial<ServiceAccount>;
    if (typeof j.client_email !== "string" || typeof j.private_key !== "string") return null;
    return { client_email: j.client_email, private_key: j.private_key, private_key_id: j.private_key_id, token_uri: j.token_uri };
  } catch {
    return null;
  }
}

/** Zugriffstoken für das Dienstkonto holen (gültig ca. 1 Stunde; pro Abruf neu, der Abruf läuft einmal täglich). */
export async function googleAccessToken(fetchFn: FetchLike, sa: ServiceAccount, now = new Date(), scope = ADWORDS_SCOPE): Promise<string> {
  const tokenUri = sa.token_uri?.startsWith("https://") ? sa.token_uri : "https://oauth2.googleapis.com/token";
  let key: CryptoKey;
  try {
    key = (await importPKCS8(sa.private_key, "RS256")) as CryptoKey;
  } catch {
    throw new AdsApiError("Google: Der private Schlüssel im Dienstkonto-JSON ist ungültig.", 400);
  }
  const iat = Math.floor(now.getTime() / 1000);
  const assertion = await new SignJWT({ scope })
    .setProtectedHeader({ alg: "RS256", typ: "JWT", ...(sa.private_key_id ? { kid: sa.private_key_id } : {}) })
    .setIssuer(sa.client_email)
    .setAudience(tokenUri)
    .setIssuedAt(iat)
    .setExpirationTime(iat + 3600)
    .sign(key);
  const res = await fetchFn(tokenUri, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
  });
  const b = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string; error_description?: string };
  if (!res.ok || !b.access_token) throw new AdsApiError(`Google-Anmeldung: ${cleanError(b.error_description ?? b.error ?? `HTTP ${res.status}`)}`, res.status);
  return b.access_token;
}

export async function search(
  fetchFn: FetchLike,
  version: string,
  token: string,
  customerId: string,
  loginCustomerId: string | null,
  query: string,
): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await fetchFn(`https://googleads.googleapis.com/${version}/customers/${customerId}/googleAds:search`, {
      method: "POST",
      redirect: "manual",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...(loginCustomerId ? { "login-customer-id": loginCustomerId } : {}),
      },
      body: JSON.stringify(pageToken ? { query, page_token: pageToken } : { query }),
    });
    const b = (await res.json().catch(() => ({}))) as { results?: Record<string, unknown>[]; nextPageToken?: string; error?: { message?: string; status?: string } };
    if (!res.ok || b.error) {
      const st = b.error?.status;
      const hint =
        st === "PERMISSION_DENIED"
          ? " (Dienstkonto im Google-Ads-Konto freigeben bzw. Zugangsstufe „Explorer“ für das Cloud-Projekt beantragen)"
          : st === "UNAUTHENTICATED"
            ? " (Dienstkonto-Schlüssel prüfen)"
            : "";
      throw new AdsApiError(`Google Ads: ${cleanError(b.error?.message ?? `HTTP ${res.status}`)}${hint}`, res.status);
    }
    out.push(...(b.results ?? []));
    if (!b.nextPageToken) break;
    pageToken = b.nextPageToken;
  }
  return out;
}

export async function fetchGoogleAccount(
  fetchFn: FetchLike,
  version: string,
  token: string,
  customerId: string,
  loginCustomerId: string | null,
): Promise<AdAccountInfo> {
  const rows = await search(fetchFn, version, token, customerId, loginCustomerId, "SELECT customer.descriptive_name, customer.currency_code, customer.time_zone FROM customer");
  const c = (rows[0]?.customer ?? {}) as { descriptiveName?: string; currencyCode?: string; timeZone?: string };
  return { name: c.descriptiveName ?? null, currency: c.currencyCode ?? null, timezone: c.timeZone ?? null, status: null };
}

const STATUS_DE: Record<string, string> = { ENABLED: "aktiv", PAUSED: "pausiert", REMOVED: "entfernt" };

export async function fetchGoogleStats(
  fetchFn: FetchLike,
  version: string,
  token: string,
  customerId: string,
  loginCustomerId: string | null,
  since: string,
  until: string,
): Promise<AdStatRow[]> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since) || !/^\d{4}-\d{2}-\d{2}$/.test(until)) throw new AdsApiError("Ungültiger Zeitraum", 400);
  const query =
    "SELECT campaign.id, campaign.name, campaign.status, segments.date, metrics.impressions, metrics.clicks, metrics.cost_micros, " +
    `metrics.conversions, metrics.conversions_value FROM campaign WHERE segments.date BETWEEN '${since}' AND '${until}'`;
  const rows = await search(fetchFn, version, token, customerId, loginCustomerId, query);
  const out: AdStatRow[] = [];
  for (const r of rows) {
    const c = (r.campaign ?? {}) as { id?: unknown; name?: unknown; status?: unknown };
    const s = (r.segments ?? {}) as { date?: unknown };
    const m = (r.metrics ?? {}) as Record<string, unknown>;
    if ((typeof c.id !== "string" && typeof c.id !== "number") || typeof s.date !== "string") continue;
    out.push({
      campaignId: String(c.id),
      campaignName: typeof c.name === "string" ? c.name : null,
      campaignStatus: typeof c.status === "string" ? (STATUS_DE[c.status] ?? c.status.toLowerCase()) : null,
      date: s.date.slice(0, 10),
      impressions: Math.round(num(m.impressions)),
      clicks: Math.round(num(m.clicks)),
      costMicros: Math.round(num(m.costMicros)),
      conversions: num(m.conversions),
      conversionsValue: num(m.conversionsValue),
      leads: 0,
      reach: null,
      raw: {},
    });
  }
  return out;
}
