/**
 * Wirkung der Newsletter (Ausbau 4d): Anfragen, neue Projekte und Aufträge nach einem Klick.
 * Zuordnung „letzter Klick“: ein Ergebnis zählt für den Newsletter, dessen Link der Kontakt zuletzt vor dem Ergebnis
 * geklickt hat – innerhalb eines Zeitfensters (Standard: Anfragen 30 Tage, Projekte/Aufträge 90 Tage).
 * Welche Photovate-Projektstatus als „Auftrag“ gelten, legt das Team in den Einstellungen fest.
 */

export interface AttributionSettings {
  orderStatusIds: string[];
  leadDays: number;
  dealDays: number;
}

export const DEFAULT_ATTRIBUTION: AttributionSettings = { orderStatusIds: [], leadDays: 30, dealDays: 90 };

export async function loadAttributionSettings(db: D1Database): Promise<AttributionSettings> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = 'attribution'`).first<{ value: string }>();
  if (!row) return { ...DEFAULT_ATTRIBUTION };
  try {
    return cleanAttribution(JSON.parse(row.value));
  } catch {
    return { ...DEFAULT_ATTRIBUTION };
  }
}

export function cleanAttribution(raw: unknown): AttributionSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const days = (v: unknown, d: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n >= 1 && n <= 365 ? n : d;
  };
  return {
    orderStatusIds: Array.isArray(r.orderStatusIds) ? [...new Set(r.orderStatusIds.filter((x): x is string => typeof x === "string" && x.length <= 64))].slice(0, 30) : [],
    leadDays: days(r.leadDays, DEFAULT_ATTRIBUTION.leadDays),
    dealDays: days(r.dealDays, DEFAULT_ATTRIBUTION.dealDays),
  };
}

export async function saveAttributionSettings(db: D1Database, s: AttributionSettings, by: string, now: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('attribution', ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .bind(JSON.stringify(s), now, by)
    .run();
}

export interface CampaignImpact {
  leads: number;
  projects: number;
  orders: number;
  orderAmount: number;
}

const ISO = "'%Y-%m-%dT%H:%M:%fZ'";

/**
 * Wirkung je Newsletter (campaignIds leer = alle). Zählt eindeutige Anfragen/Projekte; jedes Ergebnis nur einmal
 * (beim zuletzt geklickten Newsletter).
 */
export async function campaignImpact(db: D1Database, s: AttributionSettings, campaignIds?: string[]): Promise<Map<string, CampaignImpact>> {
  const filter = campaignIds?.length ? `AND m.campaign_id IN (${campaignIds.map(() => "?").join(",")})` : "";
  const ids = campaignIds ?? [];
  // Letzter Klick vor dem Ergebnis: kein anderer geklickter Newsletter desselben Kontakts dazwischen.
  const lastClick = (at: string, days: number) => `
    m.clicked_at IS NOT NULL AND m.clicked_at <= ${at} AND m.clicked_at >= strftime(${ISO}, ${at}, '-${days} days')
    AND NOT EXISTS (SELECT 1 FROM messages m2 WHERE m2.contact_id = m.contact_id AND m2.clicked_at IS NOT NULL
                    AND m2.clicked_at > m.clicked_at AND m2.clicked_at <= ${at})`;
  const orderIn = s.orderStatusIds.length ? `d.status_id IN (${s.orderStatusIds.map(() => "?").join(",")})` : "0";
  const [leads, projects, orders] = await db.batch([
    db
      .prepare(
        `SELECT m.campaign_id AS id, COUNT(DISTINCT l.id) AS n
         FROM leads l JOIN messages m ON m.contact_id = l.contact_id
         WHERE l.is_test = 0 AND l.status <> 'duplicate' AND ${lastClick("l.received_at", s.leadDays)} ${filter}
         GROUP BY m.campaign_id`,
      )
      .bind(...ids),
    db
      .prepare(
        `SELECT m.campaign_id AS id, COUNT(DISTINCT d.id) AS n
         FROM crm_deals d JOIN messages m ON m.contact_id = d.contact_id
         WHERE d.crm_deleted_at IS NULL AND d.crm_created_at IS NOT NULL AND ${lastClick("d.crm_created_at", s.dealDays)} ${filter}
         GROUP BY m.campaign_id`,
      )
      .bind(...ids),
    db
      .prepare(
        `SELECT m.campaign_id AS id, COUNT(DISTINCT d.id) AS n, SUM(coalesce(d.amount, 0)) AS amount
         FROM crm_deals d JOIN messages m ON m.contact_id = d.contact_id
         WHERE d.crm_deleted_at IS NULL AND ${orderIn}
           AND coalesce(d.status_changed_at, d.crm_created_at) IS NOT NULL
           AND ${lastClick("coalesce(d.status_changed_at, d.crm_created_at)", s.dealDays)} ${filter}
         GROUP BY m.campaign_id`,
      )
      .bind(...s.orderStatusIds, ...ids),
  ]);
  const out = new Map<string, CampaignImpact>();
  const get = (id: string) => out.get(id) ?? (out.set(id, { leads: 0, projects: 0, orders: 0, orderAmount: 0 }), out.get(id)!);
  for (const r of leads!.results as { id: string; n: number }[]) get(r.id).leads = r.n;
  for (const r of projects!.results as { id: string; n: number }[]) get(r.id).projects = r.n;
  for (const r of orders!.results as { id: string; n: number; amount: number | null }[]) {
    get(r.id).orders = r.n;
    get(r.id).orderAmount = Math.round((r.amount ?? 0) * 100) / 100;
  }
  return out;
}
