import { Hono } from "hono";
import { GOOGLE_ADS_MAX_BODY, GoogleAdsLeadSource } from "../leads/google-ads.js";
import { ingestLead } from "../leads/service.js";
import { fetchMetaLead, META_MAX_BODY, parseLeadgenNotification, toParsedMetaLead, verifyMetaSignature } from "../leads/meta-ads.js";
import { sameSecret } from "../leads/google-ads.js";
import { notifyTeam } from "../leads/notify.js";
import { createMailProvider } from "../mail/factory.js";
import { leadWebhookHandler } from "./lead-form.js";
import { handleSesEvent } from "../sns/ses-events.js";
import { parseSnsMessage, SnsVerificationError, verifySnsMessage } from "../sns/verify.js";
import type { AppDeps, AppEnv } from "../types.js";
import { applyStatus, parseWhatsAppWebhook, storeInbound, WA_MAX_BODY } from "../whatsapp/inbound.js";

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

  /**
   * Meta Lead Ads – Prüfanfrage beim Einrichten des Webhooks (App-Dashboard → Webhooks → Page → leadgen).
   * Antwort: hub.challenge als Text, wenn hub.verify_token = META_VERIFY_TOKEN.
   */
  app.get("/meta/leads", async (c) => {
    const expected = (c.env.META_VERIFY_TOKEN ?? "").trim();
    if (!expected) return c.text("not configured", 503);
    const mode = c.req.query("hub.mode");
    const token = c.req.query("hub.verify_token") ?? "";
    const challenge = c.req.query("hub.challenge") ?? "";
    if (mode !== "subscribe" || !(await sameSecret(token, expected)) || !/^[\w-]{1,200}$/.test(challenge)) {
      return c.text("forbidden", 403);
    }
    return c.text(challenge, 200);
  });

  /**
   * Meta Lead Ads – Benachrichtigungen. Signatur X-Hub-Signature-256 (App-Geheimnis) wird geprüft,
   * jeder Lead per Graph API abgerufen. Klappt ein Abruf nicht → 500, Meta stellt bis zu 36 h erneut zu
   * (bereits gespeicherte Leads werden dann übersprungen).
   */
  app.post("/meta/leads", async (c) => {
    const secrets = (c.env.META_APP_SECRET ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    const token = (c.env.META_PAGE_ACCESS_TOKEN ?? "").trim();
    if (!secrets.length || !token) return c.json({ error: "not_configured" }, 503);
    const body = await c.req.arrayBuffer();
    if (body.byteLength > META_MAX_BODY) return c.json({ error: "too_large" }, 413);
    if (!(await verifyMetaSignature(body, c.req.header("x-hub-signature-256") ?? null, secrets))) {
      console.warn("Meta-Lead: Signatur ungültig");
      return c.json({ error: "invalid_signature" }, 403);
    }
    const changes = parseLeadgenNotification(new TextDecoder().decode(body));
    if (!changes) return c.json({ error: "invalid_payload" }, 400);

    const pages = (c.env.META_PAGE_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    const fetchFn = deps.metaFetch ?? ((input: string, init?: RequestInit) => fetch(input, init));
    const provider = (deps.mailProvider ?? createMailProvider)(c.env);
    let stored = 0;
    let failed = 0;
    for (const change of changes) {
      if (pages.length && (!change.pageId || !pages.includes(change.pageId))) {
        console.warn("Meta-Lead von nicht freigegebener Seite ignoriert");
        continue;
      }
      const known = await c.env.DB.prepare(`SELECT 1 AS x FROM leads WHERE source = 'meta_ads' AND external_lead_id = ?`)
        .bind(change.leadgenId)
        .first();
      if (known) continue;
      try {
        const metaLead = await fetchMetaLead(fetchFn, c.env.META_GRAPH_VERSION ?? "v27.0", token, change.leadgenId);
        const lead = toParsedMetaLead(change, metaLead);
        const result = await ingestLead(c.env.DB, lead, new Date().toISOString());
        console.log("Meta-Lead", result.status, lead.isTest ? "(Test)" : "");
        if (result.status === "stored") {
          stored++;
          await notifyTeam(c.env, provider, lead);
        }
      } catch (err) {
        failed++;
        console.error("Meta-Lead konnte nicht abgerufen werden:", err instanceof Error ? err.message : "unbekannter Fehler");
      }
    }
    if (failed) return c.json({ error: "retry", stored, failed }, 500);
    return c.json({ ok: true, stored });
  });

  /** WhatsApp Cloud API – Prüfanfrage beim Einrichten des Webhooks (hub.verify_token = WHATSAPP_VERIFY_TOKEN). */
  app.get("/whatsapp", async (c) => {
    const expected = (c.env.WHATSAPP_VERIFY_TOKEN ?? "").trim();
    if (!expected) return c.text("not configured", 503);
    const mode = c.req.query("hub.mode");
    const token = c.req.query("hub.verify_token") ?? "";
    const challenge = c.req.query("hub.challenge") ?? "";
    if (mode !== "subscribe" || !(await sameSecret(token, expected)) || !/^[\w-]{1,200}$/.test(challenge)) return c.text("forbidden", 403);
    return c.text(challenge, 200);
  });

  /**
   * WhatsApp Cloud API – eingehende Nachrichten und Zustellstatus (Feld „messages“).
   * Signatur X-Hub-Signature-256 mit dem App-Geheimnis; nur die eingetragene Telefonnummer wird angenommen.
   */
  app.post("/whatsapp", async (c) => {
    const secrets = (c.env.WHATSAPP_APP_SECRET || c.env.META_APP_SECRET || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (!secrets.length) return c.json({ error: "not_configured" }, 503);
    const body = await c.req.arrayBuffer();
    if (body.byteLength > WA_MAX_BODY) return c.json({ error: "too_large" }, 413);
    if (!(await verifyMetaSignature(body, c.req.header("x-hub-signature-256") ?? null, secrets))) {
      console.warn("WhatsApp: Signatur ungültig");
      return c.json({ error: "invalid_signature" }, 403);
    }
    const parsed = parseWhatsAppWebhook(new TextDecoder().decode(body));
    if (!parsed) return c.json({ ok: true, ignored: true });
    const own = (c.env.WHATSAPP_PHONE_NUMBER_ID ?? "").trim();
    const mine = (id: string | null) => !own || id === own;
    const now = new Date().toISOString();
    let stored = 0;
    for (const m of parsed.inbound) {
      if (!mine(m.phoneNumberId)) continue;
      if (await storeInbound(c.env.DB, m, now)) stored++;
    }
    for (const s of parsed.statuses) if (mine(s.phoneNumberId)) await applyStatus(c.env.DB, s);
    return c.json({ ok: true, stored });
  });

  /** Website-Anfragen von Servern (z. B. Formular-Plugin der Website), Schlüssel im Header x-lead-key. */
  app.post("/leads", leadWebhookHandler(deps));

  return app;
}
