import { cleanTopics, DEFAULT_TOPICS, MAX_TOPICS } from "@pv/shared";
import { Hono } from "hono";
import { loadContactPreferences, loadTopics, preferenceStats, saveContactPreferences, saveTopics } from "../preferences/store.js";
import type { AppEnv } from "../types.js";

/** Einstellungen → Newsletter-Themen (Themenwahl statt Abmeldung) und Einstellungen je Kontakt. */
export function newsletterTopicRoutes() {
  const app = new Hono<AppEnv>();

  app.get("/", async (c) => {
    const [items, stats] = await Promise.all([loadTopics(c.env.DB), preferenceStats(c.env.DB)]);
    return c.json({ items, defaults: DEFAULT_TOPICS, max: MAX_TOPICS, stats });
  });

  app.put("/", async (c) => {
    const body = await c.req.json<{ items?: unknown }>().catch(() => ({}) as { items?: unknown });
    const r = cleanTopics(body.items);
    if ("error" in r) return c.json({ error: r.error }, 400);
    await saveTopics(c.env.DB, r.list, c.get("user").email, new Date().toISOString());
    return c.json({ items: r.list });
  });

  app.get("/contacts/:id", async (c) => {
    const prefs = await loadContactPreferences(c.env.DB, c.req.param("id"));
    if (!prefs) return c.json({ error: "not_found" }, 404);
    return c.json({ preferences: prefs, topics: await loadTopics(c.env.DB) });
  });

  /** Team ändert die Einstellungen (z. B. nach Anruf). Body: { topicsOff, frequency, pause? } */
  app.put("/contacts/:id", async (c) => {
    const db = c.env.DB;
    const id = c.req.param("id");
    if (!(await loadContactPreferences(db, id))) return c.json({ error: "not_found" }, 404);
    const body = await c.req.json<{ topicsOff?: unknown; frequency?: unknown; pause?: unknown }>().catch(() => null);
    if (!body) return c.json({ error: "invalid_body" }, 400);
    const prefs = await saveContactPreferences(
      db,
      id,
      { topicsOff: body.topicsOff, frequency: body.frequency, pause: typeof body.pause === "boolean" ? body.pause : undefined },
      { by: c.get("user").email },
    );
    return c.json({ preferences: prefs });
  });

  return app;
}
