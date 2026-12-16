/** Auswertung über alle Newsletter (Ausbau 4d): Vergleich, beste Versandzeit, Themen. */
import { recommendSendTime, type SendTimeRecommendation } from "@pv/shared";
import { campaignImpact, loadAttributionSettings, type CampaignImpact } from "./attribution.js";

const HUMAN = "coalesce(json_extract(data, '$.auto'), 0) = 0";

/** Abstand Europe/Berlin zu UTC in Stunden (Sommerzeit: letzter So. im März bis letzter So. im Oktober, je 01:00 UTC). */
export function berlinOffsetHours(d: Date): number {
  const y = d.getUTCFullYear();
  const lastSunday = (month: number) => {
    const last = new Date(Date.UTC(y, month + 1, 0, 1));
    return Date.UTC(y, month, last.getUTCDate() - last.getUTCDay(), 1);
  };
  const t = d.getTime();
  return t >= lastSunday(2) && t < lastSunday(9) ? 2 : 1;
}

export interface CampaignRowStats {
  id: string;
  name: string;
  sent_at: string | null;
  reached: number;
  opened: number;
  clicked: number;
  unsubscribed: number;
  bounced: number;
  impact: CampaignImpact;
}

export interface Insights {
  campaigns: CampaignRowStats[];
  /** [Wochentag 0=Mo..6=So][Stunde 0..23] echte Öffnungen bzw. Klicks (deutsche Zeit), letzte 180 Tage. */
  heat: { opens: number[][]; clicks: number[][]; since: string };
  topics: { interest: string; clicks: number; contacts: number }[];
}

export async function loadInsights(db: D1Database, now = new Date()): Promise<Insights> {
  const since = new Date(now.getTime() - 180 * 86_400_000).toISOString();
  const [camps, hours, topics] = await db.batch([
    db.prepare(
      `SELECT c.id, c.name, coalesce(c.finished_at, c.started_at) AS sent_at,
              SUM(CASE WHEN m.status IN ('sent','delivered','complained') THEN 1 ELSE 0 END) AS reached,
              SUM(CASE WHEN m.opened_at IS NOT NULL THEN 1 ELSE 0 END) AS opened,
              SUM(CASE WHEN m.clicked_at IS NOT NULL THEN 1 ELSE 0 END) AS clicked,
              SUM(CASE WHEN m.status = 'bounced' THEN 1 ELSE 0 END) AS bounced,
              (SELECT COUNT(DISTINCT e.message_id) FROM events e WHERE e.campaign_id = c.id AND e.type = 'email.unsubscribed') AS unsubscribed
       FROM campaigns c JOIN messages m ON m.campaign_id = c.id AND m.kind = 'campaign'
       WHERE c.channel = 'email' AND c.automation_id IS NULL AND c.status IN ('sent','sending','paused','cancelled')
       GROUP BY c.id ORDER BY sent_at DESC LIMIT 50`,
    ),
    db
      .prepare(
        `SELECT type, strftime('%Y-%m-%dT%H', occurred_at) AS h, COUNT(*) AS n FROM events
         WHERE type IN ('email.open','email.click') AND occurred_at >= ? AND ${HUMAN} GROUP BY type, h`,
      )
      .bind(since),
    db.prepare(
      `SELECT l.interest, COUNT(*) AS clicks, COUNT(DISTINCT e.contact_id) AS contacts
       FROM events e JOIN campaign_links l ON l.campaign_id = e.campaign_id AND l.idx = json_extract(e.data, '$.link')
       WHERE e.type = 'email.click' AND ${HUMAN.replace("data", "e.data")} AND l.interest IS NOT NULL
       GROUP BY l.interest ORDER BY clicks DESC LIMIT 20`,
    ),
  ]);
  const rows = camps!.results as Omit<CampaignRowStats, "impact">[];
  const impact = rows.length ? await campaignImpact(db, await loadAttributionSettings(db), rows.map((r) => r.id)) : new Map<string, CampaignImpact>();
  const grid = () => Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  const heat = { opens: grid(), clicks: grid(), since };
  for (const r of hours!.results as { type: string; h: string; n: number }[]) {
    const utc = new Date(`${r.h}:00:00Z`);
    if (Number.isNaN(utc.getTime())) continue;
    const local = new Date(utc.getTime() + berlinOffsetHours(utc) * 3_600_000);
    const wd = (local.getUTCDay() + 6) % 7; // 0 = Montag
    (r.type === "email.open" ? heat.opens : heat.clicks)[wd]![local.getUTCHours()]! += r.n;
  }
  return {
    campaigns: rows.map((r) => ({ ...r, impact: impact.get(r.id) ?? { leads: 0, projects: 0, orders: 0, orderAmount: 0 } })),
    heat,
    topics: topics!.results as Insights["topics"],
  };
}

/** Wochentag (0 = Mo) und Stunde in deutscher Zeit. */
function berlinSlot(utc: Date): { weekday: number; hour: number } {
  const local = new Date(utc.getTime() + berlinOffsetHours(utc) * 3_600_000);
  return { weekday: (local.getUTCDay() + 6) % 7, hour: local.getUTCHours() };
}

/** Versandzeit-Empfehlung für den Versand-Dialog (gleiche Datengrundlage wie die Zeitkarte der Auswertung). */
export async function loadSendTime(db: D1Database, now = new Date()): Promise<SendTimeRecommendation> {
  const since = new Date(now.getTime() - 180 * 86_400_000).toISOString();
  const [hours, starts] = await db.batch([
    db
      .prepare(
        `SELECT type, strftime('%Y-%m-%dT%H', occurred_at) AS h, COUNT(*) AS n FROM events
         WHERE type IN ('email.open','email.click') AND occurred_at >= ? AND ${HUMAN} GROUP BY type, h`,
      )
      .bind(since),
    db
      .prepare(
        `SELECT started_at FROM campaigns
         WHERE channel = 'email' AND automation_id IS NULL AND started_at IS NOT NULL AND started_at >= ?
           AND status IN ('sent','sending','paused','cancelled')`,
      )
      .bind(since),
  ]);
  const grid = () => Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  const opens = grid();
  const clicks = grid();
  for (const r of hours!.results as { type: string; h: string; n: number }[]) {
    const utc = new Date(`${r.h}:00:00Z`);
    if (Number.isNaN(utc.getTime())) continue;
    const { weekday, hour } = berlinSlot(utc);
    (r.type === "email.open" ? opens : clicks)[weekday]![hour]! += r.n;
  }
  const sendSlots = (starts!.results as { started_at: string }[])
    .map((r) => new Date(r.started_at))
    .filter((d) => !Number.isNaN(d.getTime()))
    .map(berlinSlot);
  return recommendSendTime(opens, clicks, sendSlots);
}
