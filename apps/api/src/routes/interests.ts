import { Hono } from "hono";
import { cleanInterests, DEFAULT_INTERESTS, interestCounts, loadInterests, MAX_INTERESTS, saveInterests } from "../tracking/interests.js";
import type { AppEnv } from "../types.js";

/** Einstellungen → Interessen: feste Auswahlliste für „Interesse bei Klick“. */
export function interestRoutes() {
  const app = new Hono<AppEnv>();
  app.get("/", async (c) => {
    const [items, counts] = await Promise.all([loadInterests(c.env.DB), interestCounts(c.env.DB)]);
    return c.json({ items, counts, defaults: DEFAULT_INTERESTS, max: MAX_INTERESTS });
  });
  app.put("/", async (c) => {
    const body = await c.req.json<{ items?: unknown }>().catch(() => ({}) as { items?: unknown });
    const r = cleanInterests(body.items);
    if ("error" in r) return c.json({ error: r.error }, 400);
    await saveInterests(c.env.DB, r.list, c.get("user").email, new Date().toISOString());
    return c.json({ items: r.list });
  });
  return app;
}
