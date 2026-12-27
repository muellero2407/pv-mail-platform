import { Hono } from "hono";
import { normalizeWebVisitSettings } from "@pv/shared";
import type { AppEnv } from "../types.js";
import { ownHosts } from "./track.js";
import {
  contactVisitSummary,
  loadWebVisitSettings,
  recordVisit,
  saveWebVisitSettings,
  visitScript,
  webVisitOverview,
} from "../web/visits.js";
import { adClickScript } from "../web/ad-click.js";

/**
 * Öffentlich (Public-Worker, Pfad /f):
 *   GET  /f/v.js – Skript für die Website (als Opt-in-Code im Borlabs-Dienst)
 *   POST /f/v    – Seitenaufruf (Beacon, text/plain); Antwort immer 204
 *   GET  /f/a.js – Werbe-Klick merken (Opt-in-Code eines eigenen Borlabs-Dienstes, siehe web/ad-click.ts)
 */
export function webVisitPublicRoutes() {
  const app = new Hono<AppEnv>();

  app.get("/v.js", async (c) => {
    const s = await loadWebVisitSettings(c.env.DB).catch(() => null);
    // Ausgeschaltet: leeres Skript, die Website bleibt unberührt.
    const body = s?.enabled ? visitScript(s.serviceId) : "/* MC: Website-Besuche ausgeschaltet */\n";
    return c.body(body, 200, {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=600",
      "X-Content-Type-Options": "nosniff",
    });
  });

  app.get("/a.js", (c) =>
    c.body(adClickScript(), 200, {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=600",
      "X-Content-Type-Options": "nosniff",
    }),
  );

  app.post("/v", async (c) => {
    try {
      const raw = await c.req.text();
      await recordVisit(c.env, raw, c.req.header("origin") ?? null, ownHosts(c.env));
    } catch (e) {
      console.error("Website-Besuch nicht gespeichert:", e instanceof Error ? e.message : e);
    }
    return c.body(null, 204, { "Cache-Control": "no-store" });
  });

  return app;
}

/** Admin: /api/admin/web-visits */
export function webVisitAdminRoutes() {
  const app = new Hono<AppEnv>();

  app.get("/", async (c) => {
    const [settings, overview] = await Promise.all([loadWebVisitSettings(c.env.DB), webVisitOverview(c.env.DB)]);
    const base = (c.env.PUBLIC_BASE_URL ?? "").replace(/\/+$/, "");
    return c.json({ settings, ...overview, hosts: ownHosts(c.env), scriptUrl: base ? `${base}/f/v.js` : null });
  });

  app.put("/settings", async (c) => {
    const body = await c.req.json<unknown>().catch(() => null);
    if (!body || typeof body !== "object") return c.json({ error: "invalid_request" }, 400);
    const s = normalizeWebVisitSettings(body);
    await saveWebVisitSettings(c.env.DB, s, c.get("user").email, new Date().toISOString());
    return c.json({ settings: s });
  });

  app.get("/contacts/:id", async (c) => {
    const id = c.req.param("id");
    const exists = await c.env.DB.prepare(`SELECT id FROM contacts WHERE id = ?`).bind(id).first();
    if (!exists) return c.json({ error: "not_found" }, 404);
    const [settings, summary] = await Promise.all([loadWebVisitSettings(c.env.DB), contactVisitSummary(c.env.DB, id)]);
    return c.json({ enabled: settings.enabled, ...summary });
  });

  return app;
}
