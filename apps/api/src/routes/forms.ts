import { SOCIAL_ICONS } from "../brand/social-icons.js";
import { LATO_WOFF2 } from "../brand/fonts.js";
import { ENERGY_FONTS } from "../brand/energy-assets.js";
import { isValidEmail } from "@pv/shared";
import { Hono, type Context } from "hono";
import { confirmSubscription, checkConfirmToken, requestSubscription } from "../doi/service.js";
import { consentText } from "../doi/texts.js";
import { LOGO_HEIGHT, LOGO_PNG_BASE64, LOGO_WIDTH } from "../brand/logo.js";
import { verifyTurnstile } from "../doi/turnstile.js";
import type { Env } from "../env.js";
import { escapeHtml } from "../lib/encoding.js";
import { createMailProvider } from "../mail/factory.js";
import type { AppDeps, AppEnv } from "../types.js";

/**
 * Öffentliches Newsletter-Formular mit Double-Opt-in (Public-Worker, Pfad /f).
 *   GET  /f/newsletter        – fertige Formularseite (Link oder iframe auf der Website)
 *   POST /f/subscribe         – Anmeldung (JSON), nur von freigegebenen Websites (CORS) + Turnstile
 *   GET  /f/confirm/:token    – Bestätigungsseite mit Knopf (Link-Scanner bestätigen so nicht automatisch)
 *   POST /f/confirm/:token    – Anmeldung bestätigen
 */
export function formRoutes(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const turnstile = deps.verifyTurnstile ?? verifyTurnstile;

  app.use("*", async (c, next) => {
    await next();
    if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
    c.header("X-Robots-Tag", "noindex, nofollow");
    c.header("Referrer-Policy", "strict-origin-when-cross-origin");
    c.header("X-Content-Type-Options", "nosniff");
  });

  // Logo für Formularseiten und Mails (öffentlich, lange cachebar).
  const logoBytes = Uint8Array.from(atob(LOGO_PNG_BASE64), (ch) => ch.charCodeAt(0));
  app.get("/logo.png", (c) => {
    c.header("Content-Type", "image/png");
    c.header("Cache-Control", "public, max-age=86400");
    c.header("Cross-Origin-Resource-Policy", "cross-origin");
    return c.body(logoBytes);
  });

  // Symbole sozialer Netzwerke und Schrift Lato für Newsletter (eingebettet, keine Fremd-Server).
  app.get("/social/:name", (c) => {
    const m = /^([a-z]+-(?:light|dark))\.png$/.exec(c.req.param("name"));
    const b64 = m?.[1] ? SOCIAL_ICONS[m[1]] : undefined;
    if (!b64) return c.text("Not Found", 404);
    c.header("Content-Type", "image/png");
    c.header("Cache-Control", "public, max-age=604800");
    c.header("Cross-Origin-Resource-Policy", "cross-origin");
    return c.body(Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)));
  });
  app.get("/fonts/:name", (c) => {
    const name = c.req.param("name");
    const m = /^lato-(400|700)\.woff2$/.exec(name);
    const e = /^(barlow(?:-condensed)?-\d00)\.woff2$/.exec(name);
    const b64 = m?.[1] ? LATO_WOFF2[m[1]] : e?.[1] ? ENERGY_FONTS[e[1]] : undefined;
    if (!b64) return c.text("Not Found", 404);
    c.header("Content-Type", "font/woff2");
    c.header("Cache-Control", "public, max-age=31536000, immutable");
    c.header("Access-Control-Allow-Origin", "*");
    c.header("Cross-Origin-Resource-Policy", "cross-origin");
    return c.body(Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)));
  });

  // Newsletter-Bilder aus R2 (öffentlich, unveränderlich → lange cachebar).
  app.get("/img/:name", async (c) => {
    const name = c.req.param("name");
    if (!/^[0-9A-HJKMNP-TV-Z]{26}\.(jpg|png|gif|webp)$/.test(name) || !c.env.IMAGES) return c.text("Not Found", 404);
    const obj = await c.env.IMAGES.get(`img/${name}`);
    if (!obj) return c.text("Not Found", 404);
    c.header("Content-Type", obj.httpMetadata?.contentType ?? "application/octet-stream");
    c.header("Cache-Control", "public, max-age=31536000, immutable");
    c.header("Cross-Origin-Resource-Policy", "cross-origin");
    c.header("ETag", obj.httpEtag);
    return c.body(obj.body);
  });

  app.options("/subscribe", (c) => {
    const origin = allowedOrigin(c);
    if (!origin) return c.body(null, 403);
    setCors(c, origin);
    c.header("Access-Control-Allow-Methods", "POST");
    c.header("Access-Control-Allow-Headers", "content-type");
    c.header("Access-Control-Max-Age", "600");
    return c.body(null, 204);
  });

  app.post("/subscribe", async (c) => {
    const origin = allowedOrigin(c);
    if (!origin) return c.json({ error: "origin_not_allowed" }, 403);
    setCors(c, origin);
    if (!(c.req.header("content-type") ?? "").toLowerCase().startsWith("application/json")) return c.json({ error: "json_required" }, 415);

    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body !== "object") return c.json({ error: "invalid_request" }, 400);
    const email = typeof body.email === "string" ? body.email.trim() : "";
    if (!isValidEmail(email)) return c.json({ error: "invalid_email" }, 400);
    if (body.consent !== true) return c.json({ error: "consent_required" }, 400);
    // Honeypot: von Menschen unsichtbares Feld
    if (typeof body.website === "string" && body.website.trim()) return c.json({ ok: true });

    const ip = c.req.header("cf-connecting-ip") ?? null;
    const token = typeof body.turnstileToken === "string" ? body.turnstileToken : "";
    if (!c.env.TURNSTILE_SECRET_KEY && !deps.verifyTurnstile) return c.json({ error: "not_configured" }, 503);
    if (!(await turnstile(c.env.TURNSTILE_SECRET_KEY, token, ip))) return c.json({ error: "turnstile_failed" }, 400);

    const str = (v: unknown) => (typeof v === "string" ? v : null);
    const provider = (deps.mailProvider ?? createMailProvider)(c.env);
    const result = await requestSubscription(
      c.env,
      provider,
      { email, firstName: str(body.firstName), lastName: str(body.lastName), source: str(body.source), pageUrl: str(body.pageUrl) },
      { ip, userAgent: c.req.header("user-agent") ?? null, origin, now: new Date() },
    );
    if (result.status === "mail_failed") {
      console.error("DOI-Mail fehlgeschlagen:", result.error);
      return c.json({ error: "mail_failed" }, 502);
    }
    // Immer dieselbe Antwort: verrät nicht, ob die Adresse schon bekannt, angemeldet oder gesperrt ist.
    return c.json({ ok: true });
  });

  app.get("/newsletter", (c) => {
    const env = c.env;
    const nonce = crypto.randomUUID().replace(/-/g, "");
    const source = (c.req.query("source") ?? "website").replace(/[^\w.-]/g, "").slice(0, 60) || "website";
    const embed = c.req.query("embed") === "1";
    const frameAncestors = ["'self'", ...originsOf(env)].join(" ");
    c.header(
      "Content-Security-Policy",
      [
        "default-src 'self'",
        `script-src 'nonce-${nonce}' https://challenges.cloudflare.com`,
        "frame-src https://challenges.cloudflare.com",
        "connect-src 'self'",
        "style-src 'unsafe-inline'",
        "img-src 'self' data:",
        `frame-ancestors ${frameAncestors}`,
        "base-uri 'none'",
        "form-action 'self'",
      ].join("; "),
    );
    if (!env.TURNSTILE_SITE_KEY) {
      return c.html(page("Newsletter", "<p>Das Anmeldeformular ist noch nicht eingerichtet.</p>", embed), 503);
    }
    const privacy = env.PRIVACY_POLICY_URL?.trim();
    return c.html(
      page(
        "Newsletter abonnieren",
        `<form id="f" novalidate>
  <label for="email">E-Mail-Adresse *</label>
  <input id="email" name="email" type="email" required autocomplete="email" maxlength="254">
  <div class="row">
    <div><label for="firstName">Vorname</label><input id="firstName" name="firstName" autocomplete="given-name" maxlength="100"></div>
    <div><label for="lastName">Nachname</label><input id="lastName" name="lastName" autocomplete="family-name" maxlength="100"></div>
  </div>
  <div class="hp" aria-hidden="true"><label for="website">Website</label><input id="website" name="website" tabindex="-1" autocomplete="off"></div>
  <label class="check"><input id="consent" name="consent" type="checkbox" required>
    <span>${escapeHtml(consentText(env))}${privacy ? ` <a href="${escapeHtml(privacy)}" target="_blank" rel="noopener">Datenschutzerklärung</a>` : ""}</span></label>
  <div class="cf-turnstile" data-sitekey="${escapeHtml(env.TURNSTILE_SITE_KEY)}" data-language="de"></div>
  <button type="submit" id="btn">Anmelden</button>
  <p id="msg" role="status" aria-live="polite"></p>
</form>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer nonce="${nonce}"></script>
<script nonce="${nonce}">
(() => {
  const f = document.getElementById("f"), msg = document.getElementById("msg"), btn = document.getElementById("btn");
  const show = (t, cls) => { msg.textContent = t; msg.className = cls; };
  const errors = {
    invalid_email: "Bitte geben Sie eine gültige E-Mail-Adresse ein.",
    consent_required: "Bitte bestätigen Sie die Einwilligung.",
    turnstile_failed: "Die Sicherheitsprüfung ist fehlgeschlagen. Bitte versuchen Sie es erneut.",
  };
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = f.email.value.trim();
    if (!f.email.checkValidity() || !email) return show(errors.invalid_email, "err");
    if (!f.consent.checked) return show(errors.consent_required, "err");
    const tokenEl = f.querySelector('[name="cf-turnstile-response"]');
    const turnstileToken = tokenEl ? tokenEl.value : "";
    if (!turnstileToken) return show("Bitte warten Sie, bis die Sicherheitsprüfung abgeschlossen ist.", "err");
    btn.disabled = true; show("Wird gesendet …", "");
    try {
      const res = await fetch("/f/subscribe", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, firstName: f.firstName.value, lastName: f.lastName.value, consent: true,
          website: f.website.value, turnstileToken, source: ${JSON.stringify(source)}, pageUrl: document.referrer || location.href }) });
      const data = await res.json().catch(() => ({}));
      if (res.ok) { f.reset(); f.querySelectorAll("input,button").forEach((x) => x.disabled = true);
        return show("Fast geschafft! Bitte bestätigen Sie Ihre Anmeldung über den Link in der E-Mail, die wir Ihnen gerade geschickt haben.", "ok"); }
      show(errors[data.error] || "Das hat leider nicht geklappt. Bitte versuchen Sie es später erneut.", "err");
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

  app.get("/confirm/:token", async (c) => {
    const check = await checkConfirmToken(c.env, c.req.param("token"), new Date());
    if (check.status === "invalid") return c.html(page("Link ungültig", "<p>Dieser Bestätigungslink ist ungültig.</p>"), 400);
    if (check.status === "already_confirmed") return c.html(page("Bereits bestätigt", "<p>Ihre Anmeldung ist bereits bestätigt. Vielen Dank!</p>"));
    if (check.status === "expired") return c.html(page("Link abgelaufen", expiredBody(c.env)), 410);
    const token = escapeHtml(c.req.param("token"));
    return c.html(
      page(
        "Newsletter-Anmeldung bestätigen",
        `<p>Bitte bestätigen Sie, dass Sie unseren Newsletter erhalten möchten.</p>
         <form method="post" action="/f/confirm/${token}"><button type="submit">Anmeldung bestätigen</button></form>`,
      ),
    );
  });

  app.post("/confirm/:token", async (c) => {
    const result = await confirmSubscription(c.env, c.req.param("token"), {
      ip: c.req.header("cf-connecting-ip") ?? null,
      userAgent: c.req.header("user-agent") ?? null,
      now: new Date(),
    });
    if (result.status === "invalid") return c.html(page("Link ungültig", "<p>Dieser Bestätigungslink ist ungültig.</p>"), 400);
    if (result.status === "expired") return c.html(page("Link abgelaufen", expiredBody(c.env)), 410);
    return c.html(
      page("Vielen Dank!", "<p>Ihre Anmeldung ist bestätigt. Ab sofort erhalten Sie unseren Newsletter. Abmelden können Sie sich jederzeit über den Link in jeder E-Mail.</p>"),
    );
  });

  return app;
}

/** Freigegebene Website-Origins (FORM_ALLOWED_ORIGINS) – exakt, ohne Platzhalter. */
export function originsOf(env: Env): string[] {
  return (env.FORM_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter((s) => /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(s));
}

export function allowedOrigin(c: Context<AppEnv>): string | null {
  const origin = c.req.header("origin");
  if (!origin) return null;
  let own: string | null = null;
  try {
    own = new URL(c.env.PUBLIC_BASE_URL).origin;
  } catch {
    own = null;
  }
  return origin === own || originsOf(c.env).includes(origin) ? origin : null;
}

export function setCors(c: Context<AppEnv>, origin: string) {
  c.header("Access-Control-Allow-Origin", origin);
  c.header("Vary", "Origin");
}

function expiredBody(env: Env): string {
  return `<p>Dieser Bestätigungslink ist abgelaufen (gültig 7 Tage).</p>
<p><a href="${escapeHtml(env.PUBLIC_BASE_URL.replace(/\/+$/, ""))}/f/newsletter">Bitte melden Sie sich erneut an.</a></p>`;
}

export function page(title: string, body: string, embed = false): string {
  return `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${escapeHtml(title)}</title>
<style>
 body{font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:${embed ? "transparent" : "#f5f6f8"};color:#1d2433;margin:0}
 main{max-width:520px;margin:${embed ? "0" : "10vh auto"};background:#fff;padding:${embed ? "16px" : "32px"};border-radius:12px;${embed ? "" : "box-shadow:0 1px 3px rgba(0,0,0,.08)"}}
 h1{font-size:1.4rem;margin-top:0} label{display:block;font-size:.9rem;margin:12px 0 4px}
 input:not([type=checkbox]),textarea{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #c8ced8;border-radius:8px;font-size:1rem}
 .row{display:flex;gap:12px}.row>div{flex:1}
 label.check{display:flex;gap:10px;align-items:flex-start;font-size:.85rem;line-height:1.4;margin:16px 0}
 label.check input{margin-top:3px;flex:none} .hp{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}
 .cf-turnstile{margin:12px 0} textarea{font:inherit;min-height:90px;resize:vertical}
 fieldset{border:0;padding:0;margin:12px 0 0} legend{font-size:.9rem;margin-bottom:4px}
 label.opt{display:inline-flex;gap:6px;align-items:center;margin:4px 16px 4px 0;font-size:.95rem}
 .note{font-size:.8rem;color:#5b6475;line-height:1.4}
 .nl-box{background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;padding:12px 14px;margin:16px 0}
 .nl-box .nl-title{margin:0 0 4px;font-weight:600;font-size:.95rem;color:#1e3a8a} .nl-box label.check{margin:8px 0 0}
 button{background:#1d4ed8;color:#fff;border:0;border-radius:8px;padding:12px 20px;font-size:1rem;cursor:pointer} button:disabled{opacity:.6}
 #msg{margin-top:12px} #msg.ok{color:#14532d} #msg.err{color:#7f1d1d}
 a{color:#1d4ed8} img.logo{display:block;max-width:60%;height:auto;margin:0 0 20px}
</style></head>
<body><main>${embed ? "" : `<img class="logo" src="/f/logo.png" width="${Math.round(LOGO_WIDTH / 2)}" height="${Math.round(LOGO_HEIGHT / 2)}" alt="Müller systems"><h1>${escapeHtml(title)}</h1>`}${body}</main></body></html>`;
}
