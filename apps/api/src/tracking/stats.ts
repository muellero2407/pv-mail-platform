import { campaignImpact, loadAttributionSettings, type CampaignImpact } from "./attribution.js";
/** Auswertung je Newsletter (Phase 4d). Quoten beziehen sich auf erreichte Empfänger (verschickt, ohne Unzustellbare). */

export interface LinkStat {
  idx: number;
  url: string;
  label: string | null;
  interest: string | null;
  clicks: number;
  uniqueClicks: number;
  autoClicks: number;
}

export interface Breakdown {
  key: string;
  opens: number;
  clicks: number;
}

export interface CampaignStats {
  reached: number;
  bounced: number;
  complained: number;
  opened: number;
  autoOpenedOnly: number;
  clicked: number;
  scannerOnly: number;
  unsubscribed: number;
  links: LinkStat[];
  interests: { interest: string; contacts: number }[];
  firstOpenAt: string | null;
  lastActivityAt: string | null;
  /** Ob für diesen Newsletter überhaupt gemessen wurde (Links erfasst oder Öffnungen vorhanden). */
  tracked: boolean;
  devices: Breakdown[];
  os: Breakdown[];
  clients: Breakdown[];
  regions: Breakdown[];
  providers: { key: string; sent: number; opened: number; clicked: number }[];
  /** Echte Öffnungen/Klicks je Stunde nach Versandbeginn (0–47), dazu „später“. */
  timeline: { start: string | null; opens: number[]; clicks: number[]; laterOpens: number; laterClicks: number };
  impact: CampaignImpact;
}

/** Postfach-Anbieter aus der Domain der Empfängeradresse (nur zusammengefasst, keine Einzeladressen). */
export function providerOf(domain: string): string {
  const d = domain.toLowerCase();
  if (/^(gmail|googlemail)\./.test(d)) return "Gmail";
  if (/^t-online\./.test(d)) return "T-Online";
  if (/^(gmx|web)\.(de|net|at|ch)$|^gmx\.(com|eu)$/.test(d)) return "GMX / WEB.DE";
  if (/^(outlook|hotmail|live|msn)\./.test(d)) return "Microsoft (Outlook/Hotmail)";
  if (/^(icloud|me|mac)\.com$/.test(d)) return "Apple (iCloud)";
  if (/^(yahoo|ymail)\./.test(d)) return "Yahoo";
  if (/^(freenet|arcor|vodafone|1und1|online|kabelmail|mail)\./.test(d)) return "Andere Anbieter";
  return "Firmen- und sonstige Adressen";
}

const HUMAN = "coalesce(json_extract(data, '$.auto'), 0) = 0";

export async function campaignStats(db: D1Database, campaignId: string): Promise<CampaignStats> {
  const camp = await db.prepare(`SELECT started_at, automation_id FROM campaigns WHERE id = ?`).bind(campaignId).first<{ started_at: string | null; automation_id: string | null }>();
  const start = camp?.automation_id ? null : (camp?.started_at ?? null);
  const traitQuery = (field: string, types: string) =>
    db
      .prepare(
        `SELECT type, coalesce(json_extract(data, '$.${field}'), 'unknown') AS k, COUNT(DISTINCT message_id) AS n
         FROM events WHERE campaign_id = ? AND type IN (${types}) AND ${HUMAN} GROUP BY type, k`,
      )
      .bind(campaignId);
  const [base, unsub, links, clicks, interests, times, dev, os, cli, geo, prov, timeline] = await db.batch([
    db
      .prepare(
        `SELECT
           SUM(CASE WHEN status IN ('sent','delivered','complained') THEN 1 ELSE 0 END) AS reached,
           SUM(CASE WHEN status = 'bounced' THEN 1 ELSE 0 END) AS bounced,
           SUM(CASE WHEN status = 'complained' THEN 1 ELSE 0 END) AS complained,
           SUM(CASE WHEN opened_at IS NOT NULL THEN 1 ELSE 0 END) AS opened,
           SUM(CASE WHEN opened_at IS NULL AND auto_opened_at IS NOT NULL THEN 1 ELSE 0 END) AS autoOpenedOnly,
           SUM(CASE WHEN clicked_at IS NOT NULL THEN 1 ELSE 0 END) AS clicked,
           SUM(CASE WHEN clicked_at IS NULL AND auto_clicked_at IS NOT NULL THEN 1 ELSE 0 END) AS scannerOnly
         FROM messages WHERE campaign_id = ? AND kind <> 'test'`,
      )
      .bind(campaignId),
    db
      .prepare(`SELECT COUNT(DISTINCT coalesce(message_id, contact_id)) AS n FROM events WHERE campaign_id = ? AND type = 'email.unsubscribed'`)
      .bind(campaignId),
    db.prepare(`SELECT idx, url, label, interest FROM campaign_links WHERE campaign_id = ? ORDER BY idx`).bind(campaignId),
    db
      .prepare(
        `SELECT json_extract(data, '$.link') AS idx,
                SUM(CASE WHEN json_extract(data, '$.auto') THEN 0 ELSE 1 END) AS clicks,
                COUNT(DISTINCT CASE WHEN json_extract(data, '$.auto') THEN NULL ELSE message_id END) AS uniqueClicks,
                SUM(CASE WHEN json_extract(data, '$.auto') THEN 1 ELSE 0 END) AS autoClicks
         FROM events WHERE campaign_id = ? AND type = 'email.click' GROUP BY json_extract(data, '$.link')`,
      )
      .bind(campaignId),
    db
      .prepare(
        `SELECT json_extract(data, '$.interest') AS interest, COUNT(DISTINCT contact_id) AS contacts
         FROM events WHERE campaign_id = ? AND type = 'contact.interest' GROUP BY json_extract(data, '$.interest') ORDER BY contacts DESC`,
      )
      .bind(campaignId),
    db
      .prepare(
        `SELECT MIN(CASE WHEN type = 'email.open' THEN occurred_at END) AS firstOpenAt, MAX(occurred_at) AS lastActivityAt
         FROM events WHERE campaign_id = ? AND type IN ('email.open','email.click')`,
      )
      .bind(campaignId),
    traitQuery("dev", "'email.open','email.click'"),
    traitQuery("os", "'email.open','email.click'"),
    traitQuery("cli", "'email.open'"),
    traitQuery("geo", "'email.open','email.click'"),
    db
      .prepare(
        `SELECT substr(address, instr(address, '@') + 1) AS domain, COUNT(*) AS sent,
                SUM(CASE WHEN opened_at IS NOT NULL THEN 1 ELSE 0 END) AS opened,
                SUM(CASE WHEN clicked_at IS NOT NULL THEN 1 ELSE 0 END) AS clicked
         FROM messages WHERE campaign_id = ? AND kind <> 'test' AND status IN ('sent','delivered','complained') GROUP BY domain`,
      )
      .bind(campaignId),
    db
      .prepare(
        `SELECT type, CAST((julianday(occurred_at) - julianday(?)) * 24 AS INTEGER) AS h, COUNT(*) AS n
         FROM events WHERE campaign_id = ? AND type IN ('email.open','email.click') AND ${HUMAN} AND ? IS NOT NULL
         GROUP BY type, h`,
      )
      .bind(start, campaignId, start),
  ]);
  const breakdown = (rows: unknown[]): Breakdown[] => {
    const m = new Map<string, Breakdown>();
    for (const r of rows as { type: string; k: string; n: number }[]) {
      const b = m.get(r.k) ?? { key: r.k, opens: 0, clicks: 0 };
      if (r.type === "email.open") b.opens += r.n;
      else b.clicks += r.n;
      m.set(r.k, b);
    }
    return [...m.values()].sort((a, b) => b.opens + b.clicks - (a.opens + a.clicks));
  };
  const providers = new Map<string, { key: string; sent: number; opened: number; clicked: number }>();
  for (const r of prov!.results as { domain: string; sent: number; opened: number; clicked: number }[]) {
    const key = providerOf(r.domain ?? "");
    const p = providers.get(key) ?? { key, sent: 0, opened: 0, clicked: 0 };
    p.sent += r.sent;
    p.opened += r.opened;
    p.clicked += r.clicked;
    providers.set(key, p);
  }
  const tl = { start, opens: Array<number>(48).fill(0), clicks: Array<number>(48).fill(0), laterOpens: 0, laterClicks: 0 };
  for (const r of timeline!.results as { type: string; h: number; n: number }[]) {
    const open = r.type === "email.open";
    if (r.h >= 0 && r.h < 48) (open ? tl.opens : tl.clicks)[r.h]! += r.n;
    else if (r.h >= 48) open ? (tl.laterOpens += r.n) : (tl.laterClicks += r.n);
  }
  const impact = (await campaignImpact(db, await loadAttributionSettings(db), [campaignId])).get(campaignId) ?? { leads: 0, projects: 0, orders: 0, orderAmount: 0 };
  const b = (base!.results[0] ?? {}) as Record<string, number | null>;
  const byIdx = new Map((clicks!.results as { idx: number; clicks: number; uniqueClicks: number; autoClicks: number }[]).map((r) => [Number(r.idx), r]));
  const t = (times!.results[0] ?? {}) as { firstOpenAt: string | null; lastActivityAt: string | null };
  return {
    reached: b.reached ?? 0,
    bounced: b.bounced ?? 0,
    complained: b.complained ?? 0,
    opened: b.opened ?? 0,
    autoOpenedOnly: b.autoOpenedOnly ?? 0,
    clicked: b.clicked ?? 0,
    scannerOnly: b.scannerOnly ?? 0,
    unsubscribed: (unsub!.results[0] as { n: number } | undefined)?.n ?? 0,
    links: (links!.results as Omit<LinkStat, "clicks" | "uniqueClicks" | "autoClicks">[]).map((l) => {
      const s = byIdx.get(l.idx);
      return { ...l, clicks: s?.clicks ?? 0, uniqueClicks: s?.uniqueClicks ?? 0, autoClicks: s?.autoClicks ?? 0 };
    }),
    interests: interests!.results as { interest: string; contacts: number }[],
    firstOpenAt: t.firstOpenAt ?? null,
    lastActivityAt: t.lastActivityAt ?? null,
    tracked: links!.results.length > 0 || (b.opened ?? 0) > 0 || (b.autoOpenedOnly ?? 0) > 0,
    devices: breakdown(dev!.results),
    os: breakdown(os!.results),
    clients: breakdown(cli!.results),
    regions: breakdown(geo!.results).slice(0, 8),
    providers: [...providers.values()].sort((a, b) => b.sent - a.sent),
    timeline: tl,
    impact,
  };
}
