import { Hono } from "hono";
import { GOOGLE_ADS_MAX_BODY, GoogleAdsLeadSource } from "../leads/google-ads.js";
import { ingestLead } from "../leads/service.js";
import { notifyTeam } from "../leads/notify.js";
import { createMailProvider } from "../mail/factory.js";
import { leadWebhookHandler } from "./lead-form.js";
import { handleSesEvent } from "../sns/ses-events.js";
import { parseSnsMessage, SnsVerificationError, verifySnsMessage } from "../sns/verify.js";
import type { AppDeps, AppEnv } from "../types.js";

export function webhookRoutes(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  /**
   * SES-Ereignisse über Amazon SNS (HTTPS-Abo).
   * SNS sendet Content-Type text/plain, daher Body roh lesen.
   */
  app.post("/ses", async (c) => {
    const raw = await c.req.text();
    if (raw.length > 256 * 1024) return c.json({ error: "too_large" }, 413);

    let msg;
    try {
      msg = parseSnsMessage(raw);
      const allowedTopics = c.env.SNS_ALLOWED_TOPIC_ARNS.split(",").map((s) => s.trim()).filter(Boolean);
      if (!allowedTopics.includes(msg.TopicArn)) {
        return c.json({ error: "topic_not_allowed" }, 403);
      }
      await verifySnsMessage(msg, {
        allowedRegions: [c.env.SES_REGION || "eu-north-1"],
        fetchCert: deps.fetchSnsCert,
      });
    } catch (err) {
      if (err instanceof SnsVerificationError) {
        console.warn("SNS-Prüfung fehlgeschlagen:", err.message);
        return c.json({ error: "invalid_signature" }, 403);
      }
      throw err;
    }

    switch (msg.Type) {
      case "SubscriptionConfirmation": {
        // SubscribeURL wurde in verifySnsMessage auf sns.<region>.amazonaws.com geprüft.
        const confirm =
          deps.confirmSnsSubscription ??
          (async (url: string) => {
            const res = await fetch(url, { redirect: "manual" }); // keine Weiterleitungen folgen
            if (!res.ok) throw new Error(`SNS-Bestätigung fehlgeschlagen: ${res.status}`);
          });
        await confirm(msg.SubscribeURL!);
        console.log("SNS-Abo bestätigt:", msg.TopicArn);
        return c.json({ ok: true, confirmed: true });
      }
      case "UnsubscribeConfirmation":
        console.warn("SNS-Abo wurde beendet:", msg.TopicArn);
        return c.json({ ok: true });
      case "Notification": {
        const result = await handleSesEvent(c.env.DB, msg.Message);
        return c.json({ ok: true, ...result });
      }
    }
  });

  /**
   * Google-Ads-Lead-Formulare (Webhook-URL + Schlüssel im Lead-Formular).
   * Antworten laut Google-Doku: 200 {} = angenommen, 4xx {"message"} = kein erneuter Versuch, 5xx = erneuter Versuch.
   * Doppelte Zustellung ist normal → über lead_id erkannt, Antwort trotzdem 200.
   */
  app.post("/google-ads/leads", async (c) => {
    const raw = await c.req.text();
    if (raw.length > GOOGLE_ADS_MAX_BODY) return c.json({ message: "payload too large" }, 413);
    const keys = (c.env.GOOGLE_ADS_LEAD_KEY ?? "").split(",").map((k) => k.trim()).filter(Boolean);
    const source = new GoogleAdsLeadSource(keys);
    const request = { method: "POST", url: c.req.url, headers: c.req.raw.headers, rawBody: raw };
    const check = await source.verifyRequest(request);
    if (!check.ok) {
      console.warn("Google-Ads-Lead abgelehnt:", check.reason);
      return c.json({ message: check.reason }, check.status as 400);
    }
    const [lead] = await source.parseLead(request);
    if (!lead) return c.json({ message: "invalid payload" }, 400);
    const result = await ingestLead(c.env.DB, lead, new Date().toISOString());
    if (result.status === "rejected") return c.json({ message: result.reason }, 400);
    console.log("Google-Ads-Lead", result.status, lead.isTest ? "(Test)" : "");
    if (result.status === "stored") await notifyTeam(c.env, (deps.mailProvider ?? createMailProvider)(c.env), lead);
    return c.json({});
  });

  /** Website-Anfragen von Servern (z. B. Formular-Plugin der Website), Schlüssel im Header x-lead-key. */
  app.post("/leads", leadWebhookHandler(deps));

  return app;
}
