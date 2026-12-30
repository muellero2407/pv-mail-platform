import { Hono, type Context } from "hono";
import { requestSubscription } from "../doi/service.js";
import { adClickReceiverScript } from "../web/ad-click.js";
import { loadWaConsentSettings, requestWaConsentFromForm } from "../whatsapp/consent.js";
import { consentText } from "../doi/texts.js";
import { verifyTurnstile } from "../doi/turnstile.js";
import { sameSecret } from "../leads/google-ads.js";
import { CLICK_ID_KEYS, LANDING_MAX_BODY, parseLandingLead, UTM_KEYS, type LandingParseResult } from "../leads/landingpage.js";
import type { MailProvider } from "../mail/mail-provider.js";
import { notifyTeam } from "../leads/notify.js";
import { ingestLead } from "../leads/service.js";
import { escapeHtml } from "../lib/encoding.js";
import { newId } from "../lib/ids.js";
import { visitorTokenIfEnabled } from "../web/visits.js";
import { createMailProvider } from "../mail/factory.js";
import type { AppDeps, AppEnv } from "../types.js";
import { allowedOrigin, originsOf, page, setCors } from "./forms.js";

const ERRORS: Record<string, string> = {
  invalid_email: "Bitte prüfen Sie die E-Mail-Adresse.",
  invalid_phone: "Bitte prüfen Sie die Telefonnummer.",
  contact_required: "Bitte geben Sie eine E-Mail-Adresse oder Telefonnummer an.",
};

/**
 * Gemeinsame Verarbeitung eines Website-Leads (Browser-Formular oder Server-zu-Server).
 * Antwort ohne Hinweis darauf, ob die Person schon bekannt ist.
 */
async function handleLead(c: Context<AppEnv>, deps: AppDeps, body: Record<string, unknown>, origin: string | null) {
  const parsed = parseLandingLead(body, { leadId: newId(), pageUrl: c.req.header("referer") ?? null });
  if (!parsed.ok) return c.json({ error: parsed.error, message: ERRORS[parsed.error] ?? parsed.error }, 400);
  return storeLandingLead(c, deps, parsed, origin);
}

/**
 * Speichert eine geprüfte Website-Anfrage, startet ggf. das Double-Opt-in, benachrichtigt das Team.
 * `afterStore` läuft nur für neu gespeicherte Anfragen (z. B. Energiekonzept: Typ am Kontakt, Kunden-Mail).
 */
export async function storeLandingLead(
  c: Context<AppEnv>,
  deps: AppDeps,
  parsed: Extract<LandingParseResult, { ok: true }>,
  origin: string | null,
  afterStore?: (r: { leadId: string; contactId: string | null; provider: MailProvider; now: Date }) => Promise<void>,
) {
  const { lead } = parsed;
  const now = new Date();
  const result = await ingestLead(c.env.DB, lead, now.toISOString());
  if (result.status === "rejected") return c.json({ error: "invalid_request", message: result.reason }, 400);
  if (result.status === "duplicate") return c.json({ ok: true });

  const provider = (deps.mailProvider ?? createMailProvider)(c.env);
  // Newsletter nur auf ausdrücklichen Wunsch und nur per Double-Opt-in.
  if (parsed.newsletter && lead.contact.email) {
    try {
      const r = await requestSubscription(
        c.env,
        provider,
        {
          email: lead.contact.email,
          firstName: lead.contact.firstName ?? null,
          lastName: lead.contact.lastName ?? null,
          source: lead.formName ?? "website",
          pageUrl: ((lead.rawPayload as Record<string, unknown>).pageUrl as string | null) ?? null,
        },
        { ip: c.req.header("cf-connecting-ip") ?? null, userAgent: c.req.header("user-agent") ?? null, origin, now },
      );
      if (r.status === "mail_failed") console.error("DOI-Mail zur Anfrage fehlgeschlagen:", r.error);
    } catch (err) {
      console.error("DOI zur Anfrage fehlgeschlagen:", err instanceof Error ? err.message : String(err));
    }
  }
  // WhatsApp nur auf ausdrücklichen Wunsch und nur mit Bestätigung per WhatsApp (Doppel-Opt-in, whatsapp/consent.ts).
  if (parsed.whatsapp && result.contactId) {
    try {
      await requestWaConsentFromForm(c.env.DB, {
        contactId: result.contactId,
        phone: lead.contact.phone ?? null,
        source: lead.formName ?? "website",
        leadId: result.leadId,
        ip: c.req.header("cf-connecting-ip") ?? null,
        userAgent: c.req.header("user-agent") ?? null,
        now: now.toISOString(),
      });
    } catch (err) {
      console.error("WhatsApp-Einwilligung zur Anfrage fehlgeschlagen:", err instanceof Error ? err.message : String(err));
    }
  }
  if (afterStore) {
    try {
      await afterStore({ leadId: result.leadId, contactId: result.contactId, provider, now });
    } catch (err) {
      console.error("Nachbearbeitung der Anfrage fehlgeschlagen:", err instanceof Error ? err.message : String(err));
    }
  }
  await notifyTeam(c.env, provider, lead);
  // Website-Besuche: Kennung an die einbettende Seite (das Skript speichert sie nur mit Einwilligung).
  const visitor = await visitorTokenIfEnabled(c.env, result.contactId).catch(() => null);
  return c.json(visitor ? { ok: true, visitor } : { ok: true });
}

export async function readJson(c: Context<AppEnv>): Promise<Record<string, unknown> | null> {
  if (!(c.req.header("content-type") ?? "").toLowerCase().startsWith("application/json")) return null;
  const raw = await c.req.text();
  if (raw.length > LANDING_MAX_BODY) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Website-Anfragen im Browser (Public-Worker, Pfad /f):
 *   GET  /f/anfrage  – fertiges Anfrageformular (iframe auf der Website, übernimmt gclid/fbclid/utm aus der Adresse)
 *   POST /f/lead     – Anfrage (JSON) von freigegebenen Websites (CORS) + Turnstile
 */
export function leadFormRoutes(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const turnstile = deps.verifyTurnstile ?? verifyTurnstile;

  app.options("/lead", (c) => {
    const origin = allowedOrigin(c);
    if (!origin) return c.body(null, 403);
    setCors(c, origin);
    c.header("Access-Control-Allow-Methods", "POST");
    c.header("Access-Control-Allow-Headers", "content-type");
    c.header("Access-Control-Max-Age", "600");
    return c.body(null, 204);
  });

  app.post("/lead", async (c) => {
    const origin = allowedOrigin(c);
    if (!origin) return c.json({ error: "origin_not_allowed" }, 403);
    setCors(c, origin);
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    if (typeof body.website === "string" && body.website.trim()) return c.json({ ok: true }); // Honeypot
    if (!c.env.TURNSTILE_SECRET_KEY && !deps.verifyTurnstile) return c.json({ error: "not_configured" }, 503);
    const token = typeof body.turnstileToken === "string" ? body.turnstileToken : "";
    if (!(await turnstile(c.env.TURNSTILE_SECRET_KEY, token, c.req.header("cf-connecting-ip") ?? null))) {
      return c.json({ error: "turnstile_failed" }, 400);
    }
    return handleLead(c, deps, body, origin);
  });

  app.get("/anfrage", async (c) => {
    const env = c.env;
    const nonce = crypto.randomUUID().replace(/-/g, "");
    const q = (k: string, max = 300) => (c.req.query(k) ?? "").slice(0, max);
    const embed = q("embed") === "1";
    const source = q("source", 60).replace(/[^\w.-]/g, "") || "website";
    const tracking: Record<string, string> = {};
    for (const k of [...CLICK_ID_KEYS, ...UTM_KEYS]) {
      const v = q(k, 300).trim();
      if (v) tracking[k] = v;
    }
    const pageUrl = q("page", 1000) || null;
    c.header(
      "Content-Security-Policy",
      [
        "default-src 'self'",
        `script-src 'nonce-${nonce}' https://challenges.cloudflare.com`,
        "frame-src https://challenges.cloudflare.com",
        "connect-src 'self'",
        "style-src 'unsafe-inline'",
        "img-src 'self' data:",
        `frame-ancestors ${["'self'", ...originsOf(env)].join(" ")}`,
        "base-uri 'none'",
        "form-action 'self'",
      ].join("; "),
    );
    if (!env.TURNSTILE_SITE_KEY) return c.html(page("Anfrage", "<p>Das Anfrageformular ist noch nicht eingerichtet.</p>", embed), 503);
    const privacy = env.PRIVACY_POLICY_URL?.trim();
    const interests = ["Photovoltaik", "Stromspeicher", "Wallbox", "Wärmepumpe"];
    const wa = await loadWaConsentSettings(env.DB).catch(() => null);
    const waBox = wa?.enabled
      ? `<label class="check"><input id="whatsapp" name="whatsapp" type="checkbox">
      <span>${escapeHtml(wa.checkboxText)}</span></label>`
      : "";
    const config = JSON.stringify({ source, tracking, pageUrl, origins: originsOf(env) }).replace(/</g, "\\u003c");
    return c.html(
      page(
        "Unverbindliche Anfrage",
        `<form id="f" novalidate>
  <div class="row">
    <div><label for="firstName">Vorname</label><input id="firstName" name="firstName" autocomplete="given-name" maxlength="100"></div>
    <div><label for="lastName">Nachname *</label><input id="lastName" name="lastName" autocomplete="family-name" maxlength="100" required></div>
  </div>
  <div class="row">
    <div><label for="email">E-Mail-Adresse</label><input id="email" name="email" type="email" autocomplete="email" maxlength="254"></div>
    <div><label for="phone">Telefon</label><input id="phone" name="phone" type="tel" autocomplete="tel" maxlength="40"></div>
  </div>
  <p class="note">Bitte E-Mail-Adresse oder Telefonnummer angeben.</p>
  <div class="row">
    <div><label for="postalCode">PLZ</label><input id="postalCode" name="postalCode" autocomplete="postal-code" maxlength="10" inputmode="numeric"></div>
    <div><label for="city">Ort</label><input id="city" name="city" autocomplete="address-level2" maxlength="100"></div>
  </div>
  <fieldset><legend>Wofür interessieren Sie sich?</legend>
    ${interests.map((i) => `<label class="opt"><input type="checkbox" name="interest" value="${escapeHtml(i)}"> ${escapeHtml(i)}</label>`).join("\n    ")}
  </fieldset>
  <label for="message">Ihre Nachricht</label>
  <textarea id="message" name="message" maxlength="5000"></textarea>
  <div class="hp" aria-hidden="true"><label for="website">Website</label><input id="website" name="website" tabindex="-1" autocomplete="off"></div>
  <div class="nl-box">
    <p class="nl-title">Bleiben Sie informiert: Tipps und Angebote zu PV, Speicher, Wallbox und Wärmepumpe.</p>
    <label class="check"><input id="newsletter" name="newsletter" type="checkbox">
      <span>${escapeHtml(consentText(env))}</span></label>
  </div>
  ${waBox ? `<div class="nl-box">${waBox}</div>` : ""}
  <p class="note">Ihre Angaben verwenden wir zur Bearbeitung Ihrer Anfrage.${privacy ? ` Mehr dazu in unserer <a href="${escapeHtml(privacy)}" target="_blank" rel="noopener">Datenschutzerklärung</a>.` : ""}</p>
  <div class="cf-turnstile" data-sitekey="${escapeHtml(env.TURNSTILE_SITE_KEY)}" data-language="de"></div>
  <button type="submit" id="btn">Anfrage senden</button>
  <p id="msg" role="status" aria-live="polite"></p>
</form>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer nonce="${nonce}"></script>
<script nonce="${nonce}">${adClickReceiverScript(originsOf(env))}</script>
<script nonce="${nonce}">
(() => {
  const cfg = ${config};
  const f = document.getElementById("f"), msg = document.getElementById("msg"), btn = document.getElementById("btn");
  const show = (t, cls) => { msg.textContent = t; msg.className = cls; resize(); };
  const resize = () => { try { parent.postMessage({ type: "pv-anfrage-height", height: document.documentElement.scrollHeight }, "*"); } catch {} };
  window.addEventListener("load", resize); new ResizeObserver(resize).observe(document.body);
  const submissionId = (crypto.randomUUID && crypto.randomUUID()) || String(Date.now()) + Math.random().toString(36).slice(2);
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = f.email.value.trim(), phone = f.phone.value.trim();
    if (!f.lastName.value.trim()) return show("Bitte geben Sie Ihren Nachnamen an.", "err");
    if (!email && !phone) return show("Bitte geben Sie eine E-Mail-Adresse oder Telefonnummer an.", "err");
    if (email && !f.email.checkValidity()) return show("Bitte prüfen Sie die E-Mail-Adresse.", "err");
    if (f.newsletter.checked && !email) return show("Für den Newsletter benötigen wir Ihre E-Mail-Adresse.", "err");
    const wa = !!(f.whatsapp && f.whatsapp.checked);
    if (wa && !phone) return show("Für WhatsApp benötigen wir Ihre Handynummer.", "err");
    const tokenEl = f.querySelector('[name="cf-turnstile-response"]');
    const turnstileToken = tokenEl ? tokenEl.value : "";
    if (!turnstileToken) return show("Bitte warten Sie, bis die Sicherheitsprüfung abgeschlossen ist.", "err");
    const interest = [...f.querySelectorAll('input[name="interest"]:checked')].map((x) => x.value).join(", ");
    btn.disabled = true; show("Wird gesendet …", "");
    try {
      const res = await fetch("/f/lead", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ submissionId, firstName: f.firstName.value, lastName: f.lastName.value, email, phone,
          postalCode: f.postalCode.value, city: f.city.value, message: f.message.value,
          answers: interest ? { "Interesse": interest } : {}, newsletter: f.newsletter.checked, whatsapp: wa, website: f.website.value,
          turnstileToken, formName: cfg.source, pageUrl: cfg.pageUrl || document.referrer || location.href, tracking: window.mcAdMerge ? window.mcAdMerge(cfg.tracking) : cfg.tracking }) });
      const data = await res.json().catch(() => ({}));
      if (res.ok) { f.querySelectorAll("input,button,textarea").forEach((x) => x.disabled = true);
        if (data.visitor && parent !== window) (cfg.origins || []).forEach((o) => { try { parent.postMessage({ type: "pv-visitor", token: data.visitor }, o); } catch {} });
        return show("Vielen Dank! Ihre Anfrage ist bei uns eingegangen. Wir melden uns schnellstmöglich bei Ihnen." +
          (f.newsletter.checked ? " Für den Newsletter haben wir Ihnen eine Bestätigungs-E-Mail geschickt." : "") +
          (wa ? " Per WhatsApp erhalten Sie gleich eine kurze Nachricht zur Bestätigung." : ""), "ok"); }
      show(data.message || (data.error === "turnstile_failed" ? "Die Sicherheitsprüfung ist fehlgeschlagen. Bitte versuchen Sie es erneut."
        : "Das hat leider nicht geklappt. Bitte versuchen Sie es später erneut oder rufen Sie uns an."), "err");
    } catch { show("Keine Verbindung. Bitte versuchen Sie es später erneut.", "err"); }
    btn.disabled = false;
    if (window.turnstile) window.turnstile.reset();
  });
})();
</script>`,
        embed,
      ),
    );
  });

  return app;
}

/** Server-zu-Server (z. B. Website-Plugin): POST /webhooks/leads mit Header x-lead-key = LANDINGPAGE_LEAD_KEY. */
export function leadWebhookHandler(deps: AppDeps) {
  return async (c: Context<AppEnv>) => {
    const keys = (c.env.LANDINGPAGE_LEAD_KEY ?? "").split(",").map((k) => k.trim()).filter(Boolean);
    if (!keys.length) return c.json({ error: "not_configured" }, 503);
    const given = c.req.header("x-lead-key") ?? "";
    let ok = false;
    for (const k of keys) if (await sameSecret(given, k)) ok = true;
    if (!ok) return c.json({ error: "invalid_key" }, 403);
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    return handleLead(c, deps, body, null);
  };
}
