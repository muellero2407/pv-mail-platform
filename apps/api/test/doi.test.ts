import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { addSuppression } from "../src/suppressions/repo.js";
import { countRows, insertContact, RecordingMailProvider } from "./helpers.js";

const SITE = "https://www.example.test";
const formEnv = { ...env, FORM_ALLOWED_ORIGINS: `${SITE}, https://pv.example.test`, TURNSTILE_SITE_KEY: "site-key-test", PRIVACY_POLICY_URL: "https://www.example.test/datenschutz" };

function setup(turnstileOk = true) {
  const provider = new RecordingMailProvider();
  const app = createApp({ mailProvider: () => provider, verifyTurnstile: async (_s, token) => turnstileOk && token === "ok-token" });
  return { app, provider };
}

const uid = () => crypto.randomUUID().slice(0, 8);

async function subscribe(app: ReturnType<typeof createApp>, body: Record<string, unknown>, origin = SITE) {
  return app.request(
    "/f/subscribe",
    {
      method: "POST",
      headers: { origin, "content-type": "application/json", "cf-connecting-ip": "203.0.113.7", "user-agent": "Testbrowser/1.0" },
      body: JSON.stringify({ consent: true, turnstileToken: "ok-token", ...body }),
    },
    formEnv,
  );
}

function confirmPath(provider: RecordingMailProvider): string {
  const text = provider.sent.at(-1)!.text;
  const m = text.match(/https:\/\/\S+(\/f\/confirm\/\S+)/);
  expect(m).not.toBeNull();
  return m![1]!;
}

describe("Newsletter-Anmeldung mit Double-Opt-in", () => {
  it("lässt nur freigegebene Websites zu (CORS)", async () => {
    const { app } = setup();
    const pre = await app.request("/f/subscribe", { method: "OPTIONS", headers: { origin: SITE } }, formEnv);
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe(SITE);
    expect((await app.request("/f/subscribe", { method: "OPTIONS", headers: { origin: "https://evil.test" } }, formEnv)).status).toBe(403);
    expect((await subscribe(app, { email: `x-${uid()}@example.test` }, "https://evil.test")).status).toBe(403);
    // Eigene Formularseite (PUBLIC_BASE_URL) ist immer erlaubt
    expect((await subscribe(app, { email: `own-${uid()}@example.test` }, new URL(env.PUBLIC_BASE_URL).origin)).status).toBe(200);
  });

  it("verlangt Einwilligung, gültige E-Mail und bestandene Sicherheitsprüfung", async () => {
    const { app, provider } = setup();
    expect(await (await subscribe(app, { email: `a-${uid()}@example.test`, consent: false })).json()).toEqual({ error: "consent_required" });
    expect(await (await subscribe(app, { email: "kaputt" })).json()).toEqual({ error: "invalid_email" });
    expect(await (await subscribe(app, { email: `b-${uid()}@example.test`, turnstileToken: "falsch" })).json()).toEqual({ error: "turnstile_failed" });
    // Honeypot gefüllt → scheinbar ok, aber nichts passiert
    const bot = `bot-${uid()}@example.test`;
    expect((await subscribe(app, { email: bot, website: "spam" })).status).toBe(200);
    expect(await countRows("contacts", "email = ?", bot)).toBe(0);
    expect(provider.sent).toHaveLength(0);
  });

  it("vollständiger Ablauf: Anfrage → Mail → Bestätigungsseite → bestätigt, mit Protokoll", async () => {
    const { app, provider } = setup();
    const email = `doi-${uid()}@example.test`;
    // Früher abgemeldet: neue, bestätigte Einwilligung hebt die Abmeldung auf
    await addSuppression(env.DB, { channel: "email", address: email, reason: "unsubscribe", source: "test" });

    const res = await subscribe(app, { email: email.toUpperCase(), firstName: "Erika", lastName: "Muster", source: "website", pageUrl: `${SITE}/newsletter` });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(SITE);
    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0]!.to).toBe(email);
    expect(provider.sent[0]!.text).toContain("Hallo Erika,");

    const contact = await env.DB.prepare(`SELECT * FROM contacts WHERE email = ?`).bind(email).first<Record<string, unknown>>();
    expect(contact).toMatchObject({ status: "pending", source: "form", first_name: "Erika" });
    const req = await env.DB.prepare(`SELECT * FROM consents WHERE contact_id = ? AND action = 'requested'`).bind(contact!.id).first<Record<string, unknown>>();
    expect(req).toMatchObject({ method: "form", source: "website", ip_address: "203.0.113.7", user_agent: "Testbrowser/1.0" });
    expect(String(req!.consent_text)).toContain("Newsletter");
    expect(JSON.parse(String(req!.details))).toMatchObject({ origin: SITE, pageUrl: `${SITE}/newsletter` });

    // GET zeigt nur den Knopf – Link-Scanner bestätigen nicht
    const path = confirmPath(provider);
    const page = await app.request(path, {}, formEnv);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Anmeldung bestätigen");
    expect((await env.DB.prepare(`SELECT status FROM contacts WHERE id = ?`).bind(contact!.id).first<{ status: string }>())!.status).toBe("pending");

    const done = await app.request(path, { method: "POST", headers: { "cf-connecting-ip": "203.0.113.8" } }, formEnv);
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("bestätigt");
    expect((await env.DB.prepare(`SELECT status FROM contacts WHERE id = ?`).bind(contact!.id).first<{ status: string }>())!.status).toBe("subscribed");
    const conf = await env.DB.prepare(`SELECT * FROM consents WHERE contact_id = ? AND action = 'confirmed'`).bind(contact!.id).first<Record<string, unknown>>();
    expect(conf).toMatchObject({ method: "doi_link", ip_address: "203.0.113.8", source: "website" });
    expect(JSON.parse(String(conf!.details))).toMatchObject({ requestId: req!.id });
    expect(await countRows("suppressions", "address = ?", email)).toBe(0);

    // Erneuter Klick: bereits bestätigt, kein zweiter Eintrag
    expect(await (await app.request(path, {}, formEnv)).text()).toContain("bereits bestätigt");
    await app.request(path, { method: "POST" }, formEnv);
    expect(await countRows("consents", "contact_id = ? AND action = 'confirmed'", contact!.id)).toBe(1);
  });

  it("schickt keine Mail an Gesperrte, Angemeldete oder bei zu vielen Anfragen – Antwort bleibt gleich", async () => {
    const { app, provider } = setup();
    const bounced = `bounce-${uid()}@example.test`;
    await addSuppression(env.DB, { channel: "email", address: bounced, reason: "hard_bounce", source: "test" });
    expect((await subscribe(app, { email: bounced })).status).toBe(200);

    const already = `schon-${uid()}@example.test`;
    await insertContact(`01JD${uid().toUpperCase()}${uid().toUpperCase()}AAAAAA`, already, "subscribed");
    expect((await subscribe(app, { email: already })).status).toBe(200);
    expect(provider.sent).toHaveLength(0);

    const twice = `zweimal-${uid()}@example.test`;
    await subscribe(app, { email: twice });
    await subscribe(app, { email: twice });
    expect(provider.sent).toHaveLength(1);
  });

  it("abgelaufene und manipulierte Links werden abgelehnt", async () => {
    const { app, provider } = setup();
    const email = `alt-${uid()}@example.test`;
    await subscribe(app, { email });
    const path = confirmPath(provider);
    await env.DB.prepare(
      `UPDATE consents SET occurred_at = ? WHERE action = 'requested' AND contact_id = (SELECT id FROM contacts WHERE email = ?)`,
    )
      .bind(new Date(Date.now() - 8 * 86_400_000).toISOString(), email)
      .run();
    expect((await app.request(path, { method: "POST" }, formEnv)).status).toBe(410);
    expect((await app.request(`${path.slice(0, -3)}abc`, {}, formEnv)).status).toBe(400);
    expect((await env.DB.prepare(`SELECT status FROM contacts WHERE email = ?`).bind(email).first<{ status: string }>())!.status).toBe("pending");
  });

  it("Formularseite: im öffentlichen Worker erreichbar, mit Turnstile und eingebettetem Einwilligungstext", async () => {
    const { app } = setup();
    const res = await app.request("/f/newsletter?source=messe&embed=1", {}, { ...formEnv, WORKER_ROLE: "public" });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('data-sitekey="site-key-test"');
    expect(html).toContain("Datenschutzerklärung");
    expect(html).toContain('source: "messe"');
    expect(res.headers.get("content-security-policy")).toContain(`frame-ancestors 'self' ${SITE} https://pv.example.test`);
    // ohne Site-Key: nicht eingerichtet
    expect((await app.request("/f/newsletter", {}, { ...formEnv, TURNSTILE_SITE_KEY: "" })).status).toBe(503);
    // ohne Turnstile-Secret (und ohne Test-Prüfung): Anmeldung abgelehnt
    const real = createApp({ mailProvider: () => new RecordingMailProvider() });
    const r = await real.request(
      "/f/subscribe",
      { method: "POST", headers: { origin: SITE, "content-type": "application/json" }, body: JSON.stringify({ email: "x@example.test", consent: true }) },
      formEnv,
    );
    expect(r.status).toBe(503);
  });
});

describe("Logo", () => {
  it("liefert das Logo als PNG mit Cache-Header aus", async () => {
    const res = await createApp().request("/f/logo.png", {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toContain("max-age");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(1, 4)].map((b) => String.fromCharCode(b)).join("")).toBe("PNG");
  });
});

describe("Social-Symbole und Schrift", () => {
  it("liefert Symbole und Lato aus, unbekannte Namen → 404", async () => {
    const icon = await createApp().request("/f/social/facebook-light.png", {}, env);
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toBe("image/png");
    const font = await createApp().request("/f/fonts/lato-700.woff2", {}, env);
    expect(font.status).toBe(200);
    expect(font.headers.get("content-type")).toBe("font/woff2");
    const bytes = new Uint8Array(await font.arrayBuffer());
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe("wOF2");
    expect((await createApp().request("/f/social/myspace-light.png", {}, env)).status).toBe(404);
    expect((await createApp().request("/f/fonts/lato-300.woff2", {}, env)).status).toBe(404);
  });
});
