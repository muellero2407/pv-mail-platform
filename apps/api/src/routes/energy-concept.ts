import { loadWaConsentSettings } from "../whatsapp/consent.js";
import {
  computeEnergyPersona,
  ENERGY_CONCEPT_VERSION,
  ENERGY_CONSENT_TEXT,
  ENERGY_CONSENT_VERSION,
  ENERGY_PROFILE,
  ENERGY_SCREENS,
  ENERGY_SECTIONS,
  energyAnswerLabels,
  energyInterests,
  energyKeyFacts,
  energyLeadMessage,
  evaluateEnergyConcept,
  normalizeEnergyAnswers,
  SCALE_LABELS,
} from "@pv/shared";
import { Hono } from "hono";
import { adClickReceiverScript } from "../web/ad-click.js";
import { BUILDING_JPG, LOGO_NEGATIVE_PNG } from "../brand/energy-assets.js";
import { energyConceptMail } from "../energy/mail.js";
import { ENERGY_PAGE_CSS, ENERGY_PAGE_SCRIPT } from "../energy/page-assets.js";
import { CLICK_ID_KEYS, parseLandingLead, UTM_KEYS } from "../leads/landingpage.js";
import { verifyTurnstile } from "../doi/turnstile.js";
import { newId } from "../lib/ids.js";
import { SendService } from "../mail/send-service.js";
import type { AppDeps, AppEnv } from "../types.js";
import { allowedOrigin, originsOf } from "./forms.js";
import { readJson, storeLandingLead } from "./lead-form.js";

const bytes = (b64: string) => Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));

const ERRORS: Record<string, string> = {
  invalid_email: "Bitte prüfen Sie die E-Mail-Adresse.",
  invalid_phone: "Bitte prüfen Sie die Telefonnummer.",
  contact_required: "Bitte geben Sie Ihre E-Mail-Adresse an.",
  email_required: "Bitte geben Sie Ihre E-Mail-Adresse an.",
  name_required: "Bitte geben Sie Vor- und Nachnamen an.",
  postal_code_invalid: "Bitte geben Sie eine fünfstellige Postleitzahl an.",
  consent_required: "Bitte bestätigen Sie die Einwilligung, damit wir Ihnen Ihr Energiekonzept senden dürfen.",
  answers_missing: "Bitte beantworten Sie zuerst die Fragen.",
};

/**
 * Energiekonzept-Konfigurator (Public-Worker, Pfad /f):
 *   GET  /f/energiekonzept             – Seite (Link oder iframe mit ?embed=1; übernimmt gclid/fbclid/utm)
 *   POST /f/energiekonzept/auswertung  – Ergebnis zu Antworten (nichts wird gespeichert)
 *   POST /f/energiekonzept/anfrage     – Kontakt + Antworten: Anfrage, Beratungstyp am Kontakt, Ergebnis-Mail
 *   GET  /f/ek/logo.png, /f/ek/haus.jpg – Bilder der Seite
 */
export function energyConceptRoutes(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const turnstile = deps.verifyTurnstile ?? verifyTurnstile;

  const logo = bytes(LOGO_NEGATIVE_PNG);
  const photo = bytes(BUILDING_JPG);
  app.get("/ek/:name", (c) => {
    const name = c.req.param("name");
    const body = name === "logo.png" ? logo : name === "haus.jpg" ? photo : null;
    if (!body) return c.text("Not Found", 404);
    c.header("Content-Type", name.endsWith(".png") ? "image/png" : "image/jpeg");
    c.header("Cache-Control", "public, max-age=86400");
    c.header("Cross-Origin-Resource-Policy", "cross-origin");
    return c.body(body);
  });

  app.get("/energiekonzept", async (c) => {
    const env = c.env;
    const nonce = crypto.randomUUID().replace(/-/g, "");
    const q = (k: string, max = 300) => (c.req.query(k) ?? "").slice(0, max);
    const embed = q("embed") === "1";
    const source = q("source", 60).replace(/[^\w.-]/g, "") || "energiekonzept";
    const tracking: Record<string, string> = {};
    for (const k of [...CLICK_ID_KEYS, ...UTM_KEYS]) {
      const v = q(k).trim();
      if (v) tracking[k] = v;
    }
    c.header(
      "Content-Security-Policy",
      [
        "default-src 'self'",
        `script-src 'nonce-${nonce}' https://challenges.cloudflare.com`,
        "frame-src https://challenges.cloudflare.com",
        "connect-src 'self'",
        "style-src 'unsafe-inline'",
        "img-src 'self' data:",
        "font-src 'self'",
        `frame-ancestors ${["'self'", ...originsOf(env)].join(" ")}`,
        "base-uri 'none'",
        "form-action 'self'",
      ].join("; "),
    );
    const config = JSON.stringify({
      screens: ENERGY_SCREENS,
      sections: ENERGY_SECTIONS,
      profile: ENERGY_PROFILE,
      scaleLabels: SCALE_LABELS,
      consentText: ENERGY_CONSENT_TEXT,
      waText: await loadWaConsentSettings(env.DB)
        .then((w) => (w.enabled ? w.checkboxText : null))
        .catch(() => null),
      privacyUrl: env.PRIVACY_POLICY_URL?.trim() || null,
      siteKey: env.TURNSTILE_SITE_KEY || null,
      source,
      tracking,
      pageUrl: q("page", 1000) || null,
      origins: originsOf(env),
    }).replace(/</g, "\\u003c");
    return c.html(`<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Ihr persönliches Energiekonzept – Müller systems</title>
<link rel="preload" href="/f/fonts/barlow-condensed-800.woff2" as="font" type="font/woff2" crossorigin>
<style>${ENERGY_PAGE_CSS}</style>
</head>
<body${embed ? ' class="embed"' : ""}>
<header class="top">
  <div class="top-left" id="topLeft"></div>
  <span class="logo"><img src="/f/ek/logo.png" alt="Müller systems GmbH – Effiziente Energielösungen" width="260" height="144"></span>
  <span class="top-right">Bad Königshofen</span>
</header>
<main id="app" aria-live="polite"><noscript><p>Bitte aktivieren Sie JavaScript, um Ihr Energiekonzept zu erstellen.</p></noscript></main>
<script type="application/json" id="ec-config">${config}</script>
<script nonce="${nonce}">${adClickReceiverScript(originsOf(env))}</script>
<script nonce="${nonce}">${ENERGY_PAGE_SCRIPT}</script>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&amp;onload=ecTurnstileReady" async defer nonce="${nonce}"></script>
</body></html>`);
  });

  app.post("/energiekonzept/auswertung", async (c) => {
    if (!allowedOrigin(c)) return c.json({ error: "origin_not_allowed" }, 403);
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    c.header("Cache-Control", "no-store");
    // Nur das kundenseitige Ergebnis – der Beratungstyp verlässt den Server nicht.
    return c.json(evaluateEnergyConcept(normalizeEnergyAnswers(body.answers)));
  });

  app.post("/energiekonzept/anfrage", async (c) => {
    const origin = allowedOrigin(c);
    if (!origin) return c.json({ error: "origin_not_allowed" }, 403);
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    if (typeof body.website === "string" && body.website.trim()) return c.json({ ok: true }); // Honeypot
    if (!c.env.TURNSTILE_SECRET_KEY && !deps.verifyTurnstile) return c.json({ error: "not_configured" }, 503);
    const token = typeof body.turnstileToken === "string" ? body.turnstileToken : "";
    if (!(await turnstile(c.env.TURNSTILE_SECRET_KEY, token, c.req.header("cf-connecting-ip") ?? null))) {
      return c.json({ error: "turnstile_failed" }, 400);
    }
    const fail = (error: string) => c.json({ error, message: ERRORS[error] ?? error }, 400);
    const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
    if (!s(body.firstName) || !s(body.lastName)) return fail("name_required");
    if (!s(body.email)) return fail("email_required");
    if (!/^\d{5}$/.test(s(body.postalCode))) return fail("postal_code_invalid");
    if (body.consent !== true) return fail("consent_required");

    const answers = normalizeEnergyAnswers(body.answers);
    if (Object.keys(answers).length < 3) return fail("answers_missing");
    const result = evaluateEnergyConcept(answers);
    const persona = computeEnergyPersona(answers);
    const wantsConsultation = body.wantsConsultation === true;
    const interests = energyInterests(answers, result.recommendations);

    // Lesbare Antworten (für Anfrage, Team-Mail, Photovate-Notiz) – OHNE Beratungstyp.
    const readable: Record<string, string> = { Interesse: interests.join(", "), Beratungswunsch: wantsConsultation ? "ja" : "nein" };
    for (const [k, v] of energyAnswerLabels(answers)) readable[k] = v;

    const parsed = parseLandingLead(
      {
        submissionId: body.submissionId,
        firstName: body.firstName,
        lastName: body.lastName,
        email: body.email,
        phone: body.phone,
        postalCode: body.postalCode,
        message: energyLeadMessage(energyKeyFacts(answers, result, wantsConsultation)),
        answers: readable,
        newsletter: body.newsletter === true,
        whatsapp: body.whatsapp === true,
        formName: s(body.formName).replace(/[^\w.-]/g, "").slice(0, 60) || "energiekonzept",
        pageUrl: body.pageUrl,
        tracking: body.tracking,
      },
      { leadId: newId(), pageUrl: c.req.header("referer") ?? null },
    );
    if (!parsed.ok) return fail(parsed.error);
    const now = new Date().toISOString();
    (parsed.lead.rawPayload as Record<string, unknown>).energyConcept = {
      version: ENERGY_CONCEPT_VERSION,
      answers,
      profile: result.profile,
      recommendations: result.recommendations.map((r) => ({ id: r.id, tier: r.tier, reason: r.reason })),
      summary: result.summary,
      wantsConsultation,
      consent: { given: true, textVersion: ENERGY_CONSENT_VERSION, text: ENERGY_CONSENT_TEXT, at: now },
      persona,
    };

    return storeLandingLead(c, deps, parsed, origin, async ({ leadId, contactId, provider }) => {
      if (contactId) {
        await c.env.DB.prepare(
          `UPDATE contacts SET energy_type = ?, energy_type_secondary = ?, energy_data = ?, energy_at = ? WHERE id = ?`,
        )
          .bind(
            persona.primary,
            persona.secondary,
            JSON.stringify({ model: persona.model, scores: persona.scores, motive: persona.motive, preference: persona.preference, status: persona.status, confidence: persona.confidence, leadId }),
            now,
            contactId,
          )
          .run();
      }
      const email = parsed.lead.contact.email;
      if (!email) return;
      const mail = energyConceptMail(c.env, parsed.lead.contact.firstName ?? null, result, wantsConsultation);
      // Angeforderte Mail (transaktional); eine frühere Newsletter-Abmeldung steht ihr nicht entgegen.
      const r = await new SendService(c.env, provider).sendEmail({
        to: email,
        kind: "transactional",
        contactId,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        allowSuppressionReasons: ["unsubscribe"],
      });
      if (r.status !== "sent") console.warn("Energiekonzept-Mail nicht gesendet:", r.status);
    });
  });

  return app;
}
