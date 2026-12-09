import { Hono } from "hono";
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

  return app;
}
