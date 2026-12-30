/**
 * Persönliche Einstellungen der angemeldeten Person („Einstellungen → Meine Benachrichtigungen“).
 *  GET /api/admin/me/preferences
 *  PUT /api/admin/me/preferences {waAssignedMail?, waMessageMail?}
 * Jede Person ändert nur ihre eigenen Einstellungen (Recht „view“ genügt).
 */
import { Hono } from "hono";
import { normalizeUserPrefs } from "@pv/shared";
import type { AppEnv } from "../types.js";
import { loadUserPrefs, saveUserPrefs } from "../auth/user-prefs.js";

export function myPreferenceRoutes() {
  const app = new Hono<AppEnv>();
  app.get("/", async (c) => {
    const email = c.get("user").email;
    return c.json({ email: email.toLowerCase(), prefs: await loadUserPrefs(c.env.DB, email) });
  });
  app.put("/", async (c) => {
    const email = c.get("user").email;
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const prefs = normalizeUserPrefs({ ...(await loadUserPrefs(c.env.DB, email)), ...body });
    await saveUserPrefs(c.env.DB, email, prefs);
    return c.json({ email: email.toLowerCase(), prefs });
  });
  return app;
}
