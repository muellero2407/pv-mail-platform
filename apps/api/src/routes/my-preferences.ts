/**
 * Persönliche Einstellungen der angemeldeten Person („Einstellungen → Meine Benachrichtigungen“).
 *  GET /api/admin/me/preferences
 *  PUT /api/admin/me/preferences {…Teilmenge von UserPrefs}
 * GET liefert zusätzlich das Team (für die Vertretung), die Quellen/Interessen für den Anfrage-Filter
 * und ob die Person Störungs-Mails bekommen darf (Recht „Einstellungen“).
 * Jede Person ändert nur ihre eigenen Einstellungen (Recht „view“ genügt).
 */
import { Hono } from "hono";
import { LEAD_SOURCES_FOR_PREFS, LEAD_SOURCE_LABEL, ROLE_PERMISSIONS, normalizeUserPrefs, type Role } from "@pv/shared";
import { loadTeam } from "../whatsapp/assign.js";
import { loadInterests } from "../tracking/interests.js";
import type { AppEnv } from "../types.js";
import { loadUserPrefs, saveUserPrefs } from "../auth/user-prefs.js";

export function myPreferenceRoutes() {
  const app = new Hono<AppEnv>();
  app.get("/", async (c) => {
    const email = c.get("user").email;
    const me = email.toLowerCase();
    const [prefs, team, interests] = await Promise.all([loadUserPrefs(c.env.DB, email), loadTeam(c.env.DB, me), loadInterests(c.env.DB)]);
    const account = await c.env.DB.prepare(`SELECT role FROM admin_users WHERE email = ? AND active = 1`).bind(me).first<{ role: Role }>();
    const anyUsers = account ? true : ((await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM admin_users`).first<{ n: number }>())?.n ?? 0) > 0;
    const canAlerts = account ? (ROLE_PERMISSIONS[account.role] ?? []).includes("settings") : !anyUsers;
    return c.json({
      email: me,
      prefs,
      team: team.filter((m) => m.email.toLowerCase() !== me),
      interests,
      sources: LEAD_SOURCES_FOR_PREFS.map((id) => ({ id, label: LEAD_SOURCE_LABEL[id] ?? id })),
      canAlerts,
      adminLinks: Boolean(c.env.ADMIN_BASE_URL),
    });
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
