import { normalizeSurveySettings } from "@pv/shared";
import { Hono } from "hono";
import { loadSurveySettings, saveSurveySettings, surveyOverview } from "../survey/store.js";
import type { AppEnv } from "../types.js";

/** Einstellungen → Zufriedenheit (NPS): Einstellungen, Auswertung, Antworten je Kontakt. */
export function surveyAdminRoutes() {
  const app = new Hono<AppEnv>();

  app.get("/", async (c) => {
    const d = Number(c.req.query("days"));
    const days = [30, 90, 180, 365, 3650].includes(d) ? d : 365;
    const [settings, overview] = await Promise.all([loadSurveySettings(c.env.DB), surveyOverview(c.env.DB, days)]);
    return c.json({ settings, overview });
  });

  app.put("/settings", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object") return c.json({ error: "invalid_body" }, 400);
    const raw = body as { reviewUrl?: unknown };
    const s = normalizeSurveySettings(body);
    if (typeof raw.reviewUrl === "string" && raw.reviewUrl.trim() && !s.reviewUrl) return c.json({ error: "invalid_review_url" }, 400);
    await saveSurveySettings(c.env.DB, s, c.get("user").email);
    return c.json({ settings: s });
  });

  app.get("/contacts/:id", async (c) => {
    const r = await c.env.DB.prepare(
      `SELECT r.id, r.score, r.category, r.comment, r.created_at, r.updated_at, c.name AS campaign_name, c.subject AS campaign_subject
       FROM survey_responses r LEFT JOIN campaigns c ON c.id = r.campaign_id
       WHERE r.contact_id = ? ORDER BY r.created_at DESC LIMIT 50`,
    )
      .bind(c.req.param("id"))
      .all();
    return c.json({ items: r.results });
  });

  return app;
}
