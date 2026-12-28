import { normalizeAiSettings } from "@pv/shared";
import { Hono } from "hono";
import { hasKey, loadAiSettings, saveAiSettings } from "../blog/service.js";
import type { AppEnv } from "../types.js";

/** Einstellungen → KI-Texte: Modelle und Schreibstil für Blog und Newsletter. */
export function aiSettingsRoutes() {
  const app = new Hono<AppEnv>();
  app.get("/", async (c) => c.json({ settings: await loadAiSettings(c.env.DB), keys: { gemini: hasKey(c.env, "gemini"), chatgpt: hasKey(c.env, "chatgpt") } }));
  app.put("/", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object") return c.json({ error: "invalid_body" }, 400);
    const settings = normalizeAiSettings(body);
    await saveAiSettings(c.env.DB, settings, c.get("user").email);
    return c.json({ settings });
  });
  return app;
}
