/** Auswertung je Newsletter (Phase 4d). Quoten beziehen sich auf erreichte Empfänger (verschickt, ohne Unzustellbare). */
import { INTEREST_PREFIX } from "./links.js";

export interface LinkStat {
  idx: number;
  url: string;
  label: string | null;
  interest: string | null;
  clicks: number;
  uniqueClicks: number;
  autoClicks: number;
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
}

export async function campaignStats(db: D1Database, campaignId: string): Promise<CampaignStats> {
  const [base, unsub, links, clicks, interests, times] = await db.batch([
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
         FROM messages WHERE campaign_id = ? AND kind = 'campaign'`,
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
  ]);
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
  };
}

/** Bereits vorhandene Interessen (für die Auswahl im Editor). */
export async function interestOptions(db: D1Database): Promise<string[]> {
  const rows = await db
    .prepare(`SELECT name FROM tags WHERE substr(name, 1, ?) = ? ORDER BY name LIMIT 200`)
    .bind(INTEREST_PREFIX.length, INTEREST_PREFIX)
    .all<{ name: string }>();
  return rows.results.map((r) => r.name.slice(INTEREST_PREFIX.length));
}
