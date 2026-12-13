/**
 * Meta Marketing API (Insights), geprüft am 2026-12-13 gegen
 * developers.facebook.com/docs/marketing-api/reference/ad-account/insights/ und …/reference/ad-account/:
 * GET /act_<ID>/insights mit level=campaign, time_increment=1, time_range={"since","until"}, fields …, limit.
 * Felder: campaign_id, campaign_name, spend (Text, Kontowährung), impressions, clicks, reach, actions[{action_type,value}],
 * date_start. Aktionsart „lead“ = alle Leads (Formulare auf Facebook + Website), siehe …/reference/ads-action-stats.
 * Berechtigung ads_read (eigenes Werbekonto: Standard-/Limited-Zugang genügt, keine App-Prüfung).
 */
import { AdsApiError, cleanError, num, type AdAccountInfo, type AdStatRow, type FetchLike } from "./types.js";

const INSIGHT_FIELDS = "campaign_id,campaign_name,spend,impressions,clicks,reach,actions,date_start";
const PAGE_LIMIT = 500;
const MAX_PAGES = 10;
/** Reihenfolge: erste vorhandene Aktionsart zählt als Leads. */
const LEAD_ACTIONS = ["lead", "onsite_conversion.lead_grouped", "leadgen_grouped", "offsite_conversion.fb_pixel_lead"];
const ACCOUNT_STATUS: Record<number, string> = { 1: "aktiv", 2: "deaktiviert", 3: "offene Zahlung", 7: "in Prüfung", 9: "Schonfrist", 100: "wird geschlossen", 101: "geschlossen" };

export function metaAccountId(raw: string): string | null {
  const id = raw.trim().replace(/^act_/i, "");
  return /^\d{5,20}$/.test(id) ? id : null;
}

async function graph(fetchFn: FetchLike, url: string): Promise<Record<string, unknown>> {
  const res = await fetchFn(url, { redirect: "manual", headers: { accept: "application/json" } });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: { message?: string; code?: number } };
  if (!res.ok || body.error) {
    const code = body.error?.code;
    const hint = code === 190 ? " (Token ungültig oder abgelaufen)" : code === 200 || code === 10 ? " (fehlende Berechtigung ads_read?)" : code === 4 || code === 17 ? " (Abruflimit – später erneut)" : "";
    throw new AdsApiError(`Meta: ${cleanError(body.error?.message ?? `HTTP ${res.status}`)}${hint}`, res.status);
  }
  return body;
}

export async function fetchMetaAccount(fetchFn: FetchLike, version: string, token: string, accountId: string): Promise<AdAccountInfo> {
  const url = `https://graph.facebook.com/${version}/act_${accountId}?fields=name,currency,timezone_name,account_status&access_token=${encodeURIComponent(token)}`;
  const b = await graph(fetchFn, url);
  return {
    name: typeof b.name === "string" ? b.name : null,
    currency: typeof b.currency === "string" ? b.currency : null,
    timezone: typeof b.timezone_name === "string" ? b.timezone_name : null,
    status: typeof b.account_status === "number" ? (ACCOUNT_STATUS[b.account_status] ?? String(b.account_status)) : null,
  };
}

export async function fetchMetaStats(
  fetchFn: FetchLike,
  version: string,
  token: string,
  accountId: string,
  since: string,
  until: string,
): Promise<AdStatRow[]> {
  const params = new URLSearchParams({
    level: "campaign",
    time_increment: "1",
    time_range: JSON.stringify({ since, until }),
    fields: INSIGHT_FIELDS,
    limit: String(PAGE_LIMIT),
    access_token: token,
  });
  let url: string | null = `https://graph.facebook.com/${version}/act_${accountId}/insights?${params}`;
  const out: AdStatRow[] = [];
  for (let page = 0; url && page < MAX_PAGES; page++) {
    const b = await graph(fetchFn, url);
    const data = Array.isArray(b.data) ? (b.data as Record<string, unknown>[]) : [];
    for (const r of data) {
      if (typeof r.campaign_id !== "string" || typeof r.date_start !== "string") continue;
      const actions = Array.isArray(r.actions) ? (r.actions as { action_type?: string; value?: unknown }[]) : [];
      const leadAction = LEAD_ACTIONS.map((t) => actions.find((a) => a.action_type === t)).find(Boolean);
      out.push({
        campaignId: r.campaign_id,
        campaignName: typeof r.campaign_name === "string" ? r.campaign_name : null,
        campaignStatus: null,
        date: r.date_start.slice(0, 10),
        impressions: Math.round(num(r.impressions)),
        clicks: Math.round(num(r.clicks)),
        costMicros: Math.round(num(r.spend) * 1_000_000),
        conversions: leadAction ? num(leadAction.value) : 0,
        conversionsValue: 0,
        leads: leadAction ? Math.round(num(leadAction.value)) : 0,
        reach: r.reach === undefined ? null : Math.round(num(r.reach)),
        raw: { actions: actions.slice(0, 40) },
      });
    }
    const paging = b.paging as { next?: unknown; cursors?: { after?: unknown } } | undefined;
    if (typeof paging?.next === "string" && paging.next.startsWith("https://graph.facebook.com/")) url = paging.next;
    else if (data.length >= PAGE_LIMIT && typeof paging?.cursors?.after === "string") {
      params.set("after", paging.cursors.after);
      url = `https://graph.facebook.com/${version}/act_${accountId}/insights?${params}`;
    } else url = null;
  }
  return out;
}
