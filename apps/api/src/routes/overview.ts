import { Hono } from "hono";
import { npsValue } from "@pv/shared";
import { loadScoringSettings } from "../scoring/engine.js";
import type { AppEnv } from "../types.js";

const DAY = 24 * 60 * 60 * 1000;

/**
 * Kennzahlen für die Startseite „Übersicht“. Nur Zählungen und Newsletter-Namen, keine Personendaten.
 * `leadsSince` (ISO-Zeit, optional): Anzahl neuer Leads seit diesem Zeitpunkt (für die Markierung im Menü).
 */
export function overviewRoutes() {
  const app = new Hono<AppEnv>();

  app.get("/", async (c) => {
    const db = c.env.DB;
    const now = Date.now();
    const since7 = new Date(now - 7 * DAY).toISOString();
    const raw = c.req.query("leadsSince") ?? "";
    const leadsSince = raw && !Number.isNaN(Date.parse(raw)) ? new Date(raw).toISOString() : null;

    const [contacts, consents, leads, campaigns, scheduled, recent, suppressions, sync] = await db.batch([
      db.prepare(
        `SELECT
           SUM(CASE WHEN status = 'subscribed' THEN 1 ELSE 0 END) AS subscribed,
           SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
           SUM(CASE WHEN score_level = 'hot' THEN 1 ELSE 0 END) AS hot,
           SUM(CASE WHEN score_level = 'warm' THEN 1 ELSE 0 END) AS warm,
           COUNT(*) AS total
         FROM contacts`,
      ),
      db
        .prepare(
          `SELECT
             COUNT(DISTINCT CASE WHEN action = 'confirmed' THEN contact_id END) AS confirmed,
             COUNT(DISTINCT CASE WHEN action = 'revoked' THEN contact_id END) AS revoked
           FROM consents WHERE channel = 'email' AND purpose = 'newsletter' AND occurred_at >= ?`,
        )
        .bind(since7),
      db
        .prepare(
          `SELECT
             SUM(CASE WHEN received_at >= ? THEN 1 ELSE 0 END) AS last7,
             SUM(CASE WHEN ? IS NOT NULL AND received_at > ? THEN 1 ELSE 0 END) AS since
           FROM leads WHERE is_test = 0 AND status <> 'duplicate'`,
        )
        .bind(since7, leadsSince, leadsSince),
      db.prepare(
        `SELECT SUM(CASE WHEN status = 'draft' AND automation_id IS NULL THEN 1 ELSE 0 END) AS drafts,
                SUM(CASE WHEN status IN ('sending','paused') THEN 1 ELSE 0 END) AS sending
         FROM campaigns WHERE channel = 'email'`,
      ),
      db.prepare(
        `SELECT id, name, scheduled_at, recipients_total FROM campaigns
         WHERE channel = 'email' AND status = 'scheduled' ORDER BY scheduled_at LIMIT 5`,
      ),
      db.prepare(
        `SELECT c.id, c.name, c.status, coalesce(c.finished_at, c.started_at) AS sent_at, c.recipients_total,
                (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.kind = 'campaign' AND m.status IN ('sent','delivered')) AS sent,
                (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.kind = 'campaign' AND m.status IN ('bounced','complained')) AS problems,
                (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.kind = 'campaign' AND m.opened_at IS NOT NULL) AS opened,
                (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.kind = 'campaign' AND m.clicked_at IS NOT NULL) AS clicked
         FROM campaigns c WHERE c.channel = 'email' AND c.status IN ('sent','sending','paused')
         ORDER BY coalesce(c.finished_at, c.started_at) DESC LIMIT 3`,
      ),
      db.prepare(`SELECT COUNT(*) AS n FROM suppressions WHERE channel = 'email'`),
      db.prepare(`SELECT status, finished_at, started_at FROM sync_log WHERE system = 'photovate' ORDER BY started_at DESC LIMIT 1`),
    ]);

    const one = <T>(r: D1Result<unknown>) => (r.results[0] ?? {}) as T;
    const ct = one<{ subscribed: number | null; pending: number | null; hot: number | null; warm: number | null; total: number }>(contacts!);
    const cs = one<{ confirmed: number; revoked: number }>(consents!);
    const ld = one<{ last7: number | null; since: number | null }>(leads!);
    const cp = one<{ drafts: number | null; sending: number | null }>(campaigns!);
    return c.json({
      contacts: { subscribed: ct.subscribed ?? 0, pending: ct.pending ?? 0, total: ct.total ?? 0 },
      scoring: { enabled: (await loadScoringSettings(db)).enabled, hot: ct.hot ?? 0, warm: ct.warm ?? 0 },
      survey: await surveyTile(db),
      last7Days: { newSubscribers: cs.confirmed ?? 0, unsubscribed: cs.revoked ?? 0, leads: ld.last7 ?? 0 },
      newLeads: leadsSince ? (ld.since ?? 0) : null,
      campaigns: {
        drafts: cp.drafts ?? 0,
        sending: cp.sending ?? 0,
        scheduled: scheduled!.results,
        recent: recent!.results,
      },
      suppressions: one<{ n: number }>(suppressions!).n ?? 0,
      lastSync: (sync!.results[0] as { status: string; finished_at: string | null; started_at: string } | undefined) ?? null,
    });
  });

  return app;
}

/** Kachel Zufriedenheit: NPS der letzten 90 Tage (nur wenn es Antworten gibt). */
async function surveyTile(db: D1Database): Promise<{ nps: number | null; total: number; detractors: number } | null> {
  const since = new Date(Date.now() - 90 * 86_400_000).toISOString();
  const r = await db
    .prepare(
      `SELECT SUM(category = 'promoter') AS promoter, SUM(category = 'passive') AS passive, SUM(category = 'detractor') AS detractor
       FROM survey_responses WHERE created_at >= ?`,
    )
    .bind(since)
    .first<{ promoter: number | null; passive: number | null; detractor: number | null }>();
  const c = { promoter: r?.promoter ?? 0, passive: r?.passive ?? 0, detractor: r?.detractor ?? 0 };
  const total = c.promoter + c.passive + c.detractor;
  return total ? { nps: npsValue(c), total, detractors: c.detractor } : null;
}
