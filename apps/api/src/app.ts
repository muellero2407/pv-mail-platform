import { Hono } from "hono";
import { accessAuth } from "./auth/access.js";
import { adminRoutes } from "./routes/admin.js";
import { unsubscribeRoutes } from "./routes/unsubscribe.js";
import { webhookRoutes } from "./routes/webhooks.js";
import type { AppDeps, AppEnv } from "./types.js";

export function createApp(deps: AppDeps = {}) {
  const app = new Hono<AppEnv>();
  const requireAccess = accessAuth(deps.accessKeys);

  // Öffentlich
  app.get("/api/health", async (c) => {
    let db = "ok";
    try {
      await c.env.DB.prepare("SELECT 1").first();
    } catch {
      db = "error";
    }
    return c.json({ status: db === "ok" ? "ok" : "degraded", db, time: new Date().toISOString() }, db === "ok" ? 200 : 503);
  });
  app.route("/webhooks", webhookRoutes(deps));
  app.route("/u", unsubscribeRoutes());

  // Admin-API: nur mit Cloudflare-Access-Login
  app.use("/api/admin/*", requireAccess);
  app.route("/api/admin", adminRoutes(deps));

  app.all("/api/*", (c) => c.json({ error: "not_found" }, 404));

  // Admin-Oberfläche (statische Assets) nur mit Login ausliefern
  app.use("*", requireAccess);
  app.get("*", (c) => c.env.ASSETS.fetch(c.req.raw));

  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: "internal_error" }, 500);
  });

  return app;
}
