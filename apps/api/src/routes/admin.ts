import { myPreferenceRoutes } from "./my-preferences.js";
import { Hono } from "hono";
import { isValidEmail } from "@pv/shared";
import { SendService } from "../mail/send-service.js";
import type { AppDeps, AppEnv } from "../types.js";
import { createMailProvider } from "../mail/factory.js";
import { assetRoutes, brandRoutes } from "./assets.js";
import { aiSettingsRoutes } from "./ai-settings.js";
import { blogRoutes } from "./blog.js";
import { newsletterAiRoutes } from "./newsletter-ai.js";
import { campaignRoutes } from "./campaigns.js";
import { segmentRoutes } from "./segments.js";
import { customFieldRoutes } from "./custom-fields.js";
import { crmRoutes } from "./crm.js";
import { crmWriteRoutes } from "./crm-write.js";
import { offerRoutes } from "./offers.js";
import { appointmentRoutes } from "./appointments.js";
import { importRoutes } from "./import.js";
import { leadRoutes } from "./leads.js";
import { automationRoutes } from "./automations.js";
import { interestRoutes } from "./interests.js";
import { newsletterTopicRoutes } from "./newsletter-topics.js";
import { surveyAdminRoutes } from "./survey-admin.js";
import { tagRoutes } from "./tags.js";
import { backupRoutes } from "./backup.js";
import { adsRoutes } from "./ads.js";
import { overviewRoutes } from "./overview.js";
import { workspaceRoutes } from "./workspace.js";
import { suppressionRoutes } from "./suppressions.js";
import { scoringRoutes } from "./scoring.js";
import { geoRoutes } from "./geo.js";
import { gridRoutes } from "./grid.js";
import { mastrRoutes } from "./mastr.js";
import { mapRoutes } from "./map.js";
import { webVisitAdminRoutes } from "./web-visits.js";
import { existingCustomerRoutes } from "./existing-customers.js";
import { savedBlockRoutes } from "./saved-blocks.js";
import { testimonialRoutes } from "./testimonials.js";
import { userRoutes } from "./users.js";
import { whatsappRoutes } from "./whatsapp.js";
import { requireRole } from "../auth/users.js";

export function adminRoutes(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  // CSRF-Schutz: Ändernde Admin-Anfragen nur als JSON. Browser können JSON nicht
  // ohne CORS-Preflight an fremde Origins schicken (DELETE ebenso), und CORS ist hier nicht freigegeben.
  app.use("*", async (c, next) => {
    if (["POST", "PUT", "PATCH"].includes(c.req.method)) {
      const type = c.req.header("content-type") ?? "";
      // Ausnahme: Bild-Upload als Rohdaten – nur mit eigenem Header (erzwingt bei fremden Origins einen CORS-Preflight).
      const upload =
        c.req.header("x-pv-upload") === "1" &&
        ((c.req.path === "/api/admin/assets" && /^image\//i.test(type)) ||
          (c.req.path === "/api/admin/mastr/registrations" && /^application\/pdf/i.test(type)));
      if (!upload && !type.toLowerCase().startsWith("application/json")) return c.json({ error: "json_required" }, 415);
    }
    return next();
  });

  // Rolle und Rechte (Benutzerverwaltung): nach dem CSRF-Schutz, vor allen Bereichen.
  app.use("*", requireRole());

  app.get("/me", (c) => c.json({ user: c.get("user"), account: c.get("account") }));
  app.route("/me/preferences", myPreferenceRoutes());
  app.route("/users", userRoutes());
  app.route("/whatsapp", whatsappRoutes(deps));
  app.route("/suppressions", suppressionRoutes());
  app.route("/crm", crmRoutes(deps));
  app.route("/crm-write", crmWriteRoutes(deps));
  app.route("/offers", offerRoutes(deps));
  app.route("/appointments", appointmentRoutes(deps));
  app.route("/import", importRoutes());
  app.route("/leads", leadRoutes());
  app.route("/overview", overviewRoutes());
  app.route("/workspace", workspaceRoutes());
  app.route("/interests", interestRoutes());
  app.route("/newsletter-topics", newsletterTopicRoutes());
  app.route("/survey", surveyAdminRoutes());
  app.route("/tags", tagRoutes());
  app.route("/scoring", scoringRoutes());
  app.route("/geo", geoRoutes());
  app.route("/grid", gridRoutes());
  app.route("/mastr", mastrRoutes(deps));
  app.route("/map", mapRoutes(deps));
  app.route("/web-visits", webVisitAdminRoutes());
  app.route("/existing-customers", existingCustomerRoutes());
  app.route("/backup", backupRoutes());
  app.route("/ads", adsRoutes(deps));
  app.route("/automations", automationRoutes(deps));
  app.route("/saved-blocks", savedBlockRoutes());
  app.route("/testimonials", testimonialRoutes());
  app.route("/campaigns", campaignRoutes(deps));
  app.route("/blog", blogRoutes(deps));
  app.route("/ai-settings", aiSettingsRoutes());
  app.route("/newsletter-ai", newsletterAiRoutes(deps));
  app.route("/segments", segmentRoutes());
  app.route("/custom-fields", customFieldRoutes());
  app.route("/brand", brandRoutes());
  app.route("/assets", assetRoutes(deps));

  app.post("/test-mail", async (c) => {
    const body = await c.req.json<{ to?: string }>().catch(() => ({}) as { to?: string });
    const to = body.to?.trim() || c.get("user").email;
    if (!isValidEmail(to)) return c.json({ error: "invalid_email" }, 400);

    const provider = (deps.mailProvider ?? createMailProvider)(c.env);
    const service = new SendService(c.env, provider);
    const sentAt = new Date().toISOString();
    const outcome = await service.sendEmail({
      to,
      kind: "test",
      subject: `Testmail ${sentAt}`,
      text: [
        "Hallo,",
        "",
        "dies ist eine Testmail aus dem Marketing Cockpit.",
        `Ausgelöst von ${c.get("user").email} um ${sentAt} (UTC).`,
        "",
        "Abmelden: {{unsubscribe_url}}",
      ].join("\n"),
      html: `<!doctype html><html lang="de"><body style="font-family:Arial,sans-serif">
<p>Hallo,</p>
<p>dies ist eine <strong>Testmail</strong> aus dem Marketing Cockpit.</p>
<p style="color:#666;font-size:13px">Ausgelöst um ${sentAt} (UTC).</p>
<p style="font-size:12px"><a href="{{unsubscribe_url}}">Abmelden</a></p>
</body></html>`,
    });

    switch (outcome.status) {
      case "sent":
        return c.json(outcome, 200);
      case "suppressed":
      case "not_subscribed":
        return c.json(outcome, 409);
      case "failed":
        return c.json(outcome, 502);
    }
  });

  return app;
}
