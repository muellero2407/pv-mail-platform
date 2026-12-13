/**
 * Werbe-Cockpit, Phase 6b: Kampagnen steuern (pausieren, aktivieren, Tagesbudget) – NUR nach Bestätigung.
 * Ablauf: live lesen → „prüfen“ (Plattform prüft die Änderung ohne sie auszuführen) → signierte Bestätigung,
 * 10 Minuten gültig, einmal verwendbar → ausführen, vorher erneut live lesen (hat sich inzwischen etwas geändert → abbrechen).
 *
 * Google Ads (geprüft 2026-12-13, developers.google.com/google-ads/api/rest/examples und reference/rpc/v26):
 *   POST /v26/customers/<ID>/campaigns:mutate {operations:[{update:{resourceName,status}, updateMask:"status"}], validateOnly}
 *   POST /v26/customers/<ID>/campaignBudgets:mutate {operations:[{update:{resourceName, amountMicros}, updateMask:"amount_micros"}], validateOnly}
 *   CampaignStatus ENABLED/PAUSED/REMOVED; campaign_budget.amount_micros (Tagesbudget bei period DAILY),
 *   explicitly_shared/reference_count (gemeinsames Budget mehrerer Kampagnen), total_amount_micros (Laufzeitbudget → hier nicht änderbar).
 * Meta (geprüft 2026-12-13, developers.facebook.com/docs/marketing-api/reference/ad-campaign-group, Abschnitt Updating):
 *   POST /<CAMPAIGN_ID> mit status (ACTIVE/PAUSED), daily_budget (int64, kleinste Währungseinheit = Cent, siehe bidding/overview/budgets),
 *   execution_options=["validate_only"]; Antwort {success:true}. Budget entweder an der Kampagne oder an den Anzeigengruppen –
 *   Budgets von Anzeigengruppen sind im Abschnitt Updating der Ad-Set-Referenz nicht dokumentiert → hier nicht änderbar.
 *   Berechtigung ads_management.
 */
import type { Env } from "../env.js";
import { base64UrlDecode, base64UrlEncode } from "../lib/encoding.js";
import { googleAccessToken, parseServiceAccount, search } from "./google.js";
import type { AdAccountRow } from "./sync.js";
import { AdsApiError, cleanError, num, type AdPlatform, type FetchLike } from "./types.js";

export type CampaignState = "active" | "paused" | "removed" | "other";
export type ChangeAction = "pause" | "enable" | "budget";

export interface LiveCampaign {
  platform: AdPlatform;
  accountId: string;
  campaignId: string;
  name: string | null;
  status: CampaignState;
  statusLabel: string;
  currency: string;
  budget: {
    /** daily = Tagesbudget der Kampagne (änderbar); lifetime/custom = Laufzeitbudget; adset = an den Anzeigengruppen; none = unbekannt */
    kind: "daily" | "lifetime" | "custom" | "adset" | "none";
    amount: number | null;
    resource: string | null;
    shared: boolean;
    sharedCount: number;
  };
}

export interface PlannedChange {
  action: ChangeAction;
  from: string;
  to: string;
  /** Neues Tagesbudget in Mikro-Einheiten (nur action budget). */
  newMicros?: number;
  warnings: string[];
}

const META_STATUS: Record<string, CampaignState> = { ACTIVE: "active", PAUSED: "paused", DELETED: "removed", ARCHIVED: "removed" };
const GOOGLE_STATUS: Record<string, CampaignState> = { ENABLED: "active", PAUSED: "paused", REMOVED: "removed" };
const STATE_LABEL: Record<CampaignState, string> = { active: "aktiv", paused: "pausiert", removed: "entfernt", other: "unbekannt" };
const META_EFFECTIVE: Record<string, string> = { WITH_ISSUES: "aktiv, mit Problemen", IN_PROCESS: "wird bearbeitet" };

export const MAX_DAILY_BUDGET = 100_000;
export const CHANGES_PER_HOUR = 30;
const TOKEN_TTL_MS = 10 * 60_000;
const defaultFetch: FetchLike = (input, init) => fetch(input, init);

/** Nachkommastellen der Währung (EUR 2, JPY 0 …). */
export function currencyDigits(currency: string): number {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

function minorUnits(currency: string): number {
  return 10 ** currencyDigits(currency);
}

// ---------------------------------------------------------------------------
// Live-Zustand
// ---------------------------------------------------------------------------

async function googleToken(env: Env, fetchFn: FetchLike): Promise<string> {
  const sa = parseServiceAccount(env.GOOGLE_ADS_SERVICE_ACCOUNT);
  if (!sa) throw new AdsApiError("Google: Secret GOOGLE_ADS_SERVICE_ACCOUNT fehlt oder ist kein gültiges Dienstkonto-JSON.", 503);
  return googleAccessToken(fetchFn, sa);
}

function metaToken(env: Env): string {
  if (!env.META_ADS_ACCESS_TOKEN) throw new AdsApiError("Meta: Secret META_ADS_ACCESS_TOKEN fehlt.", 503);
  return env.META_ADS_ACCESS_TOKEN;
}

const metaVersion = (env: Env) => env.META_GRAPH_VERSION ?? "v27.0";
const googleVersion = (env: Env) => env.GOOGLE_ADS_API_VERSION ?? "v26";

export function validCampaignId(platform: AdPlatform, id: string): boolean {
  return /^\d{1,20}$/.test(id) && (platform === "meta" || id.length <= 19);
}

export async function fetchLiveCampaign(env: Env, account: AdAccountRow, campaignId: string, fetchFn: FetchLike = defaultFetch): Promise<LiveCampaign> {
  if (!validCampaignId(account.platform, campaignId)) throw new AdsApiError("Ungültige Kampagnen-ID", 400);
  const currency = account.currency ?? "EUR";
  if (account.platform === "meta") {
    const token = metaToken(env);
    const url = `https://graph.facebook.com/${metaVersion(env)}/${campaignId}?fields=id,name,account_id,status,effective_status,daily_budget,lifetime_budget&access_token=${encodeURIComponent(token)}`;
    const res = await fetchFn(url, { redirect: "manual", headers: { accept: "application/json" } });
    const b = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: { message?: string; code?: number } };
    if (!res.ok || b.error) throw metaError(b.error, res.status);
    if (String(b.account_id ?? "") !== account.external_id) throw new AdsApiError("Die Kampagne gehört nicht zu diesem Werbekonto.", 404);
    const status = META_STATUS[String(b.status)] ?? "other";
    const eff = typeof b.effective_status === "string" ? META_EFFECTIVE[b.effective_status] : undefined;
    const daily = num(b.daily_budget);
    const lifetime = num(b.lifetime_budget);
    const unit = minorUnits(currency);
    return {
      platform: "meta",
      accountId: account.id,
      campaignId,
      name: typeof b.name === "string" ? b.name : null,
      status,
      statusLabel: status === "active" && eff ? eff : STATE_LABEL[status],
      currency,
      budget:
        daily > 0
          ? { kind: "daily", amount: daily / unit, resource: null, shared: false, sharedCount: 1 }
          : lifetime > 0
            ? { kind: "lifetime", amount: lifetime / unit, resource: null, shared: false, sharedCount: 1 }
            : { kind: "adset", amount: null, resource: null, shared: false, sharedCount: 1 },
    };
  }
  const token = await googleToken(env, fetchFn);
  const rows = await search(
    fetchFn,
    googleVersion(env),
    token,
    account.external_id,
    account.login_customer_id,
    "SELECT campaign.id, campaign.name, campaign.status, campaign.campaign_budget, campaign_budget.amount_micros, campaign_budget.total_amount_micros, " +
      `campaign_budget.explicitly_shared, campaign_budget.reference_count, campaign_budget.period FROM campaign WHERE campaign.id = ${campaignId}`,
  );
  const r = rows[0];
  if (!r) throw new AdsApiError("Kampagne in diesem Google-Ads-Konto nicht gefunden.", 404);
  const c = (r.campaign ?? {}) as { name?: unknown; status?: unknown; campaignBudget?: unknown };
  const bu = (r.campaignBudget ?? {}) as { amountMicros?: unknown; totalAmountMicros?: unknown; explicitlyShared?: unknown; referenceCount?: unknown; period?: unknown };
  const status = GOOGLE_STATUS[String(c.status)] ?? "other";
  const resource = typeof c.campaignBudget === "string" && c.campaignBudget.startsWith(`customers/${account.external_id}/campaignBudgets/`) ? c.campaignBudget : null;
  const amount = num(bu.amountMicros);
  const total = num(bu.totalAmountMicros);
  const custom = bu.period === "CUSTOM_PERIOD" || (total > 0 && !amount);
  const sharedCount = Math.max(1, Math.round(num(bu.referenceCount)));
  return {
    platform: "google_ads",
    accountId: account.id,
    campaignId,
    name: typeof c.name === "string" ? c.name : null,
    status,
    statusLabel: STATE_LABEL[status],
    currency,
    budget: custom
      ? { kind: "custom", amount: total / 1_000_000, resource, shared: bu.explicitlyShared === true, sharedCount }
      : amount > 0 && resource
        ? { kind: "daily", amount: amount / 1_000_000, resource, shared: bu.explicitlyShared === true, sharedCount }
        : { kind: "none", amount: null, resource, shared: false, sharedCount },
  };
}

function metaError(err: { message?: string; code?: number } | undefined, status: number): AdsApiError {
  const code = err?.code;
  const hint =
    code === 190
      ? " (Token ungültig oder abgelaufen)"
      : code === 200 || code === 10
        ? " (fehlende Berechtigung – für Änderungen braucht der Token ads_management)"
        : code === 4 || code === 17 || code === 613 || code === 80004
          ? " (Abruflimit – später erneut)"
          : "";
  return new AdsApiError(`Meta: ${cleanError(err?.message ?? `HTTP ${status}`)}${hint}`, status >= 400 ? status : 502);
}

// ---------------------------------------------------------------------------
// Planen und ausführen
// ---------------------------------------------------------------------------

export function fmtMoney(n: number, currency: string): string {
  return new Intl.NumberFormat("de-DE", { style: "currency", currency, minimumFractionDigits: currencyDigits(currency) }).format(n);
}

/** Prüft, ob die gewünschte Änderung zum Live-Zustand passt. Wirft AdsApiError (400/409) mit deutschem Text. */
export function planChange(live: LiveCampaign, action: ChangeAction, dailyBudget?: number): PlannedChange {
  if (action === "pause") {
    if (live.status !== "active") throw new AdsApiError(`Die Kampagne ist ${live.statusLabel}, nicht aktiv.`, 409);
    return { action, from: "active", to: "paused", warnings: [] };
  }
  if (action === "enable") {
    if (live.status !== "paused") throw new AdsApiError(`Die Kampagne ist ${live.statusLabel}, nicht pausiert.`, 409);
    const warnings = ["Ab sofort entstehen wieder Kosten."];
    return { action, from: "paused", to: "active", warnings };
  }
  if (live.budget.kind !== "daily" || live.budget.amount === null) {
    const why =
      live.budget.kind === "adset"
        ? "Das Budget liegt bei den Anzeigengruppen – bitte im Werbeanzeigenmanager ändern."
        : live.budget.kind === "lifetime" || live.budget.kind === "custom"
          ? "Die Kampagne hat ein Laufzeitbudget – bitte direkt bei der Plattform ändern."
          : "Für diese Kampagne ist kein Tagesbudget lesbar.";
    throw new AdsApiError(why, 409);
  }
  if (live.status === "removed") throw new AdsApiError("Die Kampagne ist entfernt.", 409);
  if (typeof dailyBudget !== "number" || !Number.isFinite(dailyBudget) || dailyBudget <= 0) throw new AdsApiError("Bitte ein Tagesbudget größer 0 angeben.", 400);
  if (dailyBudget > MAX_DAILY_BUDGET) throw new AdsApiError(`Höchstens ${fmtMoney(MAX_DAILY_BUDGET, live.currency)} je Tag.`, 400);
  const unit = minorUnits(live.currency);
  const minor = Math.round(dailyBudget * unit);
  const rounded = minor / unit;
  const old = live.budget.amount;
  if (Math.round(old * unit) === minor) throw new AdsApiError("Das Tagesbudget ist bereits so eingestellt.", 400);
  const warnings: string[] = [];
  const change = (rounded - old) / old;
  if (change >= 0.5) warnings.push(`Erhöhung um ${Math.round(change * 100)} % – das Tagesbudget steigt deutlich.`);
  if (live.platform === "google_ads") warnings.push("Google behandelt den Wert als durchschnittliches Tagesbudget: An einzelnen Tagen kann mehr ausgegeben werden, im Monat höchstens das 30,4-Fache.");
  if (live.budget.shared && live.budget.sharedCount > 1)
    warnings.push(`Gemeinsames Budget: Die Änderung gilt für alle ${live.budget.sharedCount} Kampagnen, die dieses Budget nutzen.`);
  if (live.status === "paused") warnings.push("Die Kampagne ist pausiert – das neue Budget wirkt erst nach dem Aktivieren.");
  return { action, from: String(old), to: String(rounded), newMicros: minor * (1_000_000 / unit), warnings };
}

/** Änderung an die Plattform senden; validateOnly = nur prüfen lassen (nichts wird geändert). */
export async function executeChange(
  env: Env,
  account: AdAccountRow,
  live: LiveCampaign,
  change: PlannedChange,
  validateOnly: boolean,
  fetchFn: FetchLike = defaultFetch,
): Promise<void> {
  if (account.platform === "meta") {
    const token = metaToken(env);
    const body = new URLSearchParams({ access_token: token });
    if (change.action === "budget") body.set("daily_budget", String(Math.round((change.newMicros ?? 0) / (1_000_000 / minorUnits(live.currency)))));
    else body.set("status", change.action === "pause" ? "PAUSED" : "ACTIVE");
    if (validateOnly) body.set("execution_options", JSON.stringify(["validate_only"]));
    const res = await fetchFn(`https://graph.facebook.com/${metaVersion(env)}/${live.campaignId}`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: body.toString(),
    });
    const b = (await res.json().catch(() => ({}))) as { success?: boolean; error?: { message?: string; code?: number } };
    if (!res.ok || b.error || b.success === false) throw metaError(b.error, res.status);
    return;
  }
  const token = await googleToken(env, fetchFn);
  const path = change.action === "budget" ? "campaignBudgets:mutate" : "campaigns:mutate";
  const operation =
    change.action === "budget"
      ? { update: { resourceName: live.budget.resource, amountMicros: change.newMicros }, updateMask: "amount_micros" }
      : { update: { resourceName: `customers/${account.external_id}/campaigns/${live.campaignId}`, status: change.action === "pause" ? "PAUSED" : "ENABLED" }, updateMask: "status" };
  const res = await fetchFn(`https://googleads.googleapis.com/${googleVersion(env)}/customers/${account.external_id}/${path}`, {
    method: "POST",
    redirect: "manual",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(account.login_customer_id ? { "login-customer-id": account.login_customer_id } : {}),
    },
    body: JSON.stringify({ operations: [operation], ...(validateOnly ? { validateOnly: true } : {}) }),
  });
  const b = (await res.json().catch(() => ({}))) as { error?: { message?: string; status?: string; details?: unknown[] } };
  if (!res.ok || b.error) {
    const detail = googleErrorDetail(b.error?.details);
    const hint =
      b.error?.status === "PERMISSION_DENIED"
        ? " (Für Änderungen braucht das Dienstkonto in Google Ads die Zugriffsstufe „Standard“ statt „Nur Lesezugriff“.)"
        : "";
    throw new AdsApiError(`Google Ads: ${cleanError(detail ?? b.error?.message ?? `HTTP ${res.status}`)}${hint}`, res.status >= 400 ? res.status : 502);
  }
}

/** Erste Fehlermeldung aus GoogleAdsFailure (details[].errors[].message), falls vorhanden. */
function googleErrorDetail(details: unknown[] | undefined): string | null {
  if (!Array.isArray(details)) return null;
  for (const d of details) {
    const errors = (d as { errors?: { message?: unknown }[] } | null)?.errors;
    if (Array.isArray(errors)) for (const e of errors) if (typeof e?.message === "string") return e.message;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Bestätigungs-Token (HMAC, kein Personenbezug, 10 Minuten)
// ---------------------------------------------------------------------------

export interface ChangeTokenPayload {
  acc: string;
  cid: string;
  act: ChangeAction;
  from: string;
  to: string;
  micros?: number;
  name: string | null;
  exp: number;
  n: string;
}

const CONTEXT = "adschange:v1:";

async function key(secret: string): Promise<CryptoKey> {
  if (!secret || secret.length < 32) throw new Error("UNSUBSCRIBE_SECRET fehlt oder ist kürzer als 32 Zeichen.");
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function signChangeToken(secret: string, live: LiveCampaign, change: PlannedChange, now = Date.now()): Promise<string> {
  const payload: ChangeTokenPayload = {
    acc: live.accountId,
    cid: live.campaignId,
    act: change.action,
    from: change.from,
    to: change.to,
    ...(change.newMicros !== undefined ? { micros: change.newMicros } : {}),
    name: live.name,
    exp: now + TOKEN_TTL_MS,
    n: base64UrlEncode(crypto.getRandomValues(new Uint8Array(9))),
  };
  const body = base64UrlEncode(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign("HMAC", await key(secret), new TextEncoder().encode(CONTEXT + body));
  return `${body}.${base64UrlEncode(sig)}`;
}

export async function verifyChangeToken(secret: string, token: string, now = Date.now()): Promise<ChangeTokenPayload | null> {
  const [body, sigText, extra] = token.split(".");
  if (!body || !sigText || extra !== undefined || token.length > 2000) return null;
  let sig: Uint8Array;
  try {
    sig = base64UrlDecode(sigText);
  } catch {
    return null;
  }
  if (sig.length !== 32) return null;
  const ok = await crypto.subtle.verify("HMAC", await key(secret), sig, new TextEncoder().encode(CONTEXT + body));
  if (!ok) return null;
  try {
    const p = JSON.parse(new TextDecoder().decode(base64UrlDecode(body))) as ChangeTokenPayload;
    return p.exp > now ? p : null;
  } catch {
    return null;
  }
}

export async function tokenHash(token: string): Promise<string> {
  return base64UrlEncode(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
}

/** Stimmt der Live-Zustand noch mit dem bestätigten Ausgangswert überein? */
export function stillMatches(live: LiveCampaign, p: ChangeTokenPayload): boolean {
  if (p.act === "budget") {
    if (live.budget.kind !== "daily" || live.budget.amount === null) return false;
    const unit = minorUnits(live.currency);
    return Math.round(live.budget.amount * unit) === Math.round(Number(p.from) * unit);
  }
  return live.status === p.from;
}
