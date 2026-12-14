/**
 * Werbe-Cockpit: Auswertung eines Zeitraums. Kombiniert die Zahlen der Plattformen (Ausgaben, Klicks, Conversions)
 * mit dem, was wirklich ankam: Anfragen im Marketing Cockpit (Lead-Formulare, Website mit gclid/fbclid/utm)
 * und daraus entstandene Photovate-Projekte/Aufträge (Kohorte: Anfragen dieses Zeitraums, Projekt innerhalb dealDays).
 */
import { berlinHourOf } from "../crm/sync.js";
import { loadAttributionSettings } from "../tracking/attribution.js";
import { addDays, berlinDate } from "./sync.js";
import type { AdPlatform } from "./types.js";

export interface Figures {
  cost: number;
  impressions: number;
  clicks: number;
  platformConversions: number;
  leads: number;
  projects: number;
  orders: number;
  revenue: number;
}

const empty = (): Figures => ({ cost: 0, impressions: 0, clicks: 0, platformConversions: 0, leads: 0, projects: 0, orders: 0, revenue: 0 });

/** Mitternacht deutscher Zeit eines Kalendertags als UTC-Zeitstempel. */
export function berlinMidnightUtc(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  for (const offset of [1, 2]) {
    const t = new Date(Date.UTC(y, m - 1, d, 0) - offset * 3_600_000);
    if (berlinDate(t) === date && berlinHourOf(t) === 0) return t.toISOString();
  }
  return new Date(Date.UTC(y, m - 1, d) - 3_600_000).toISOString();
}

const GOOGLE_CLICK = new Set(["gclid", "gbraid", "wbraid"]);
const GOOGLE_UTM = new Set(["google", "adwords", "googleads", "google_ads"]);
const META_UTM = new Set(["facebook", "fb", "instagram", "ig", "meta"]);

interface LeadRow {
  id: string;
  source: string;
  campaign_id: string | null;
  campaign_name: string | null;
  click_id_type: string | null;
  utm: string;
  contact_id: string | null;
  received_at: string;
}

export function leadPlatform(l: Pick<LeadRow, "source" | "click_id_type" | "utm">): AdPlatform | null {
  if (l.source === "google_ads") return "google_ads";
  if (l.source === "meta_ads") return "meta";
  if (l.click_id_type && GOOGLE_CLICK.has(l.click_id_type)) return "google_ads";
  if (l.click_id_type === "fbclid") return "meta";
  let utm: Record<string, unknown> = {};
  try {
    utm = JSON.parse(l.utm) as Record<string, unknown>;
  } catch {
    /* leer */
  }
  const src = typeof utm.utm_source === "string" ? utm.utm_source.toLowerCase() : "";
  const medium = typeof utm.utm_medium === "string" ? utm.utm_medium.toLowerCase() : "";
  const paid = /cpc|ppc|paid|ads?$|cpm|social_paid/.test(medium);
  if (GOOGLE_UTM.has(src) && paid) return "google_ads";
  if (META_UTM.has(src) && paid) return "meta";
  return null;
}

export async function adsReport(db: D1Database, from: string, to: string) {
  const settings = await loadAttributionSettings(db);
  const accounts = await db
    .prepare(`SELECT id, platform, external_id, name, currency, account_status, active, last_sync_at, last_error FROM ad_accounts ORDER BY platform, name`)
    .all<{ id: string; platform: AdPlatform; external_id: string; name: string | null; currency: string | null; account_status: string | null; active: number; last_sync_at: string | null; last_error: string | null }>();

  const camp = await db
    .prepare(
      `SELECT s.platform, s.campaign_id, max(s.campaign_name) AS name, max(a.currency) AS currency,
         (SELECT x.campaign_status FROM ad_campaign_stats x WHERE x.platform = s.platform AND x.campaign_id = s.campaign_id ORDER BY x.date DESC LIMIT 1) AS status,
         sum(s.impressions) AS impressions, sum(s.clicks) AS clicks, sum(s.cost_micros) AS cost_micros, sum(s.conversions) AS conversions
       FROM ad_campaign_stats s JOIN ad_accounts a ON a.id = s.ad_account_id
       WHERE s.date >= ? AND s.date <= ? GROUP BY s.platform, s.campaign_id`,
    )
    .bind(from, to)
    .all<{ platform: AdPlatform; campaign_id: string; name: string | null; currency: string | null; status: string | null; impressions: number; clicks: number; cost_micros: number; conversions: number }>();
  const known = await db
    .prepare(`SELECT platform, campaign_id, max(campaign_name) AS name FROM ad_campaign_stats GROUP BY platform, campaign_id`)
    .all<{ platform: AdPlatform; campaign_id: string; name: string | null }>();
  const daily = await db
    .prepare(`SELECT date, sum(cost_micros) AS cost_micros, sum(clicks) AS clicks, sum(impressions) AS impressions, sum(conversions) AS conversions
       FROM ad_campaign_stats WHERE date >= ? AND date <= ? GROUP BY date`)
    .bind(from, to)
    .all<{ date: string; cost_micros: number; clicks: number; impressions: number; conversions: number }>();
  const leads = await db
    .prepare(
      `SELECT id, source, campaign_id, campaign_name, click_id_type, utm, contact_id, received_at FROM leads
       WHERE is_test = 0 AND status NOT IN ('duplicate', 'rejected') AND received_at >= ? AND received_at < ? ORDER BY received_at`,
    )
    .bind(berlinMidnightUtc(from), berlinMidnightUtc(addDays(to, 1)))
    .all<LeadRow>();

  // Kampagnen-Zeilen
  const key = (p: string, id: string) => `${p}|${id}`;
  const rows = new Map<string, Figures & { platform: AdPlatform; campaignId: string | null; name: string; status: string | null; currency: string | null; controllable: boolean }>();
  for (const c of camp.results) {
    rows.set(key(c.platform, c.campaign_id), {
      ...empty(),
      platform: c.platform,
      campaignId: c.campaign_id,
      name: c.name ?? c.campaign_id,
      status: c.status,
      currency: c.currency,
      controllable: true,
      cost: (c.cost_micros ?? 0) / 1_000_000,
      impressions: c.impressions ?? 0,
      clicks: c.clicks ?? 0,
      platformConversions: c.conversions ?? 0,
    });
  }
  const byName = new Map<string, string>();
  const byId = new Set<string>();
  for (const k of known.results) {
    byId.add(key(k.platform, k.campaign_id));
    if (k.name) byName.set(`${k.platform}|${k.name.trim().toLowerCase()}`, k.campaign_id);
  }
  const rowFor = (platform: AdPlatform, campaignId: string | null, fallbackName: string | null) => {
    const k = key(platform, campaignId ?? "");
    let r = rows.get(k);
    if (!r) {
      const name = campaignId ? (known.results.find((x) => x.platform === platform && x.campaign_id === campaignId)?.name ?? fallbackName ?? campaignId) : "(ohne Kampagnenzuordnung)";
      r = { ...empty(), platform, campaignId, name, status: null, currency: null, controllable: !!campaignId && byId.has(key(platform, campaignId)) };
      rows.set(k, r);
    }
    return r;
  };

  // Anfragen zuordnen
  const dailyLeads = new Map<string, number>();
  let organic = 0;
  const leadTargets: { lead: LeadRow; row: Figures }[] = [];
  for (const l of leads.results) {
    const platform = leadPlatform(l);
    if (!platform) {
      organic++;
      continue;
    }
    const ref = (l.campaign_id ?? "").trim();
    let campaignId: string | null = null;
    if (ref && byId.has(key(platform, ref))) campaignId = ref;
    else if (ref && byName.has(`${platform}|${ref.toLowerCase()}`)) campaignId = byName.get(`${platform}|${ref.toLowerCase()}`)!;
    else if (l.campaign_name && byName.has(`${platform}|${l.campaign_name.trim().toLowerCase()}`)) campaignId = byName.get(`${platform}|${l.campaign_name.trim().toLowerCase()}`)!;
    else if (ref && (l.source === "google_ads" || l.source === "meta_ads")) campaignId = ref; // Kampagne noch ohne Kennzahlen
    const row = rowFor(platform, campaignId, l.campaign_name);
    row.leads++;
    const d = berlinDate(new Date(l.received_at));
    dailyLeads.set(d, (dailyLeads.get(d) ?? 0) + 1);
    leadTargets.push({ lead: l, row });
  }

  // Projekte/Aufträge aus diesen Anfragen (letzte Anfrage vor dem Projekt gewinnt; jedes Projekt einmal)
  const contactIds = [...new Set(leadTargets.map((t) => t.lead.contact_id).filter((x): x is string => !!x))];
  const orderSet = new Set(settings.orderStatusIds);
  for (let i = 0; i < contactIds.length; i += 90) {
    const ids = contactIds.slice(i, i + 90);
    const deals = await db
      .prepare(
        `SELECT id, contact_id, status_id, amount, coalesce(crm_created_at, created_at) AS created FROM crm_deals
         WHERE crm_deleted_at IS NULL AND contact_id IN (${ids.map(() => "?").join(",")})`,
      )
      .bind(...ids)
      .all<{ id: string; contact_id: string; status_id: string | null; amount: number | null; created: string }>();
    for (const d of deals.results) {
      const created = Date.parse(d.created);
      const candidates = leadTargets.filter(
        (t) => t.lead.contact_id === d.contact_id && Date.parse(t.lead.received_at) <= created + 60 * 60_000 && created - Date.parse(t.lead.received_at) <= settings.dealDays * 86_400_000,
      );
      const last = candidates[candidates.length - 1];
      if (!last) continue;
      last.row.projects++;
      if (d.status_id && orderSet.has(d.status_id)) {
        last.row.orders++;
        last.row.revenue += d.amount ?? 0;
      }
    }
  }

  // Summen
  const campaigns = [...rows.values()].sort((a, b) => b.cost - a.cost || b.leads - a.leads);
  const sum = (list: Figures[]) =>
    list.reduce((t, r) => {
      for (const k of Object.keys(t) as (keyof Figures)[]) t[k] += r[k];
      return t;
    }, empty());
  const platforms = (["google_ads", "meta"] as AdPlatform[])
    .map((p) => ({ platform: p, ...sum(campaigns.filter((c) => c.platform === p)) }))
    .filter((p) => p.cost || p.leads || accounts.results.some((a) => a.platform === p.platform));
  const currencies = [...new Set(accounts.results.map((a) => a.currency).filter(Boolean))];

  const days: { date: string; cost: number; clicks: number; impressions: number; conversions: number; leads: number }[] = [];
  const dmap = new Map(daily.results.map((d) => [d.date, d]));
  for (let d = from, n = 0; d <= to && n < 400; d = addDays(d, 1), n++) {
    const x = dmap.get(d);
    days.push({
      date: d,
      cost: (x?.cost_micros ?? 0) / 1_000_000,
      clicks: x?.clicks ?? 0,
      impressions: x?.impressions ?? 0,
      conversions: x?.conversions ?? 0,
      leads: dailyLeads.get(d) ?? 0,
    });
  }

  return {
    from,
    to,
    accounts: accounts.results,
    currency: currencies.length === 1 ? currencies[0] : currencies.length ? null : "EUR",
    totals: sum(campaigns),
    platforms,
    campaigns,
    daily: days,
    organicLeads: organic,
    orderStatusConfigured: settings.orderStatusIds.length > 0,
    dealDays: settings.dealDays,
  };
}
