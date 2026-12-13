import { Hono } from "hono";
import { DEFAULT_SCORING, normalizeScoring } from "@pv/shared";
import { loadScoringSettings, saveScoringSettings, scoringCursor } from "../scoring/engine.js";
import type { AppEnv } from "../types.js";

/** Einstellungen → Lead-Scoring und Liste der heißesten Kontakte. */
export function scoringRoutes() {
  const app = new Hono<AppEnv>();

  app.get("/", async (c) => {
    const db = c.env.DB;
    const settings = await loadScoringSettings(db);
    const [levels, pending, top, cursor] = await Promise.all([
      db.prepare(`SELECT score_level AS level, COUNT(*) AS n FROM contacts WHERE score_level <> 'cold' GROUP BY score_level`).all<{ level: string; n: number }>(),
      db
        .prepare(`SELECT COUNT(*) AS n FROM contacts WHERE score_updated_at IS NULL AND id IN (SELECT contact_id FROM score_points)`)
        .first<{ n: number }>(),
      db
        .prepare(
          `SELECT c.id, c.first_name, c.last_name, c.company, c.email, c.city, c.status, c.score, c.score_level, c.score_hot_at,
                  (SELECT MAX(occurred_at) FROM score_points p WHERE p.contact_id = c.id) AS last_activity,
                  EXISTS (SELECT 1 FROM crm_deals d WHERE d.contact_id = c.id AND d.crm_deleted_at IS NULL) AS has_deal
           FROM contacts c WHERE c.score > 0 ORDER BY c.score DESC, last_activity DESC LIMIT 50`,
        )
        .all(),
      scoringCursor(db),
    ]);
    const counts: Record<string, number> = { hot: 0, warm: 0 };
    for (const r of levels.results) counts[r.level] = r.n;
    // Nachholen läuft, solange der Cursor mehr als 1 h zurückliegt.
    const catchingUp = settings.enabled && !!cursor && Date.now() - Date.parse(cursor) > 3_600_000 ? cursor : null;
    return c.json({ settings, defaults: DEFAULT_SCORING, counts, pending: pending?.n ?? 0, catchingUp, top: top.results });
  });

  app.put("/", async (c) => {
    const body = await c.req.json<{ settings?: unknown }>().catch(() => ({}) as { settings?: unknown });
    if (!body.settings || typeof body.settings !== "object") return c.json({ error: "invalid_settings" }, 400);
    const s = normalizeScoring(body.settings);
    await saveScoringSettings(c.env.DB, s, c.get("user").email);
    return c.json({ settings: s });
  });

  return app;
}
