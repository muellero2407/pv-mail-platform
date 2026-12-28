import { Hono } from "hono";
import { accessAuth } from "./auth/access.js";
import { adminRoutes } from "./routes/admin.js";
import { leadFormRoutes } from "./routes/lead-form.js";
import { energyConceptRoutes } from "./routes/energy-concept.js";
import { blogPublicRoutes } from "./routes/blog.js";
import { formRoutes } from "./routes/forms.js";
import { trackRoutes } from "./routes/track.js";
import { webVisitPublicRoutes } from "./routes/web-visits.js";
import { surveyRoutes } from "./routes/survey.js";
import { unsubscribeRoutes } from "./routes/unsubscribe.js";
import { webhookRoutes } from "./routes/webhooks.js";
import type { AppDeps, AppEnv } from "./types.js";

export function createApp(deps: AppDeps = {}) {
  const app = new Hono<AppEnv>();
  const requireAccess = accessAuth(deps.accessKeys);

  // Öffentlicher Worker: nur Abmeldung, Anmeldeformular, Webhooks und Health-Check. Admin-API und Oberfläche gibt es dort nicht.
  app.use("*", async (c, next) => {
    if (c.env.WORKER_ROLE === "public") {
      const path = new URL(c.req.url).pathname;
      const allowed = path === "/api/health" || path.startsWith("/u/") || path.startsWith("/f/") || path.startsWith("/t/") || path.startsWith("/webhooks/");
      if (!allowed) return c.text("Not Found", 404);
    }
    return next();
  });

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
  app.route("/t", trackRoutes());
  app.route("/f", formRoutes(deps));
  app.route("/f", leadFormRoutes(deps));
  app.route("/f", energyConceptRoutes(deps));
  app.route("/f", webVisitPublicRoutes());
  app.route("/f", blogPublicRoutes());
  app.route("/f/umfrage", surveyRoutes());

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
