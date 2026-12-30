import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { Env } from "../src/env.js";
import { hmacSha256Hex } from "../src/leads/meta-ads.js";
import { runWhatsAppConsentTick } from "../src/whatsapp/consent.js";
import { countRows, RecordingMailProvider } from "./helpers.js";

async function insertContact(phone: string): Promise<string> {
  const id = `01J${crypto.randomUUID().replace(/-/g, "").toUpperCase().replace(/[ILOU]/g, "A").slice(0, 23)}`;
  const now = new Date().toISOString();
  await env.DB.prepare(`INSERT INTO contacts (id, email, phone, status, created_at, updated_at) VALUES (?, ?, ?, 'none', ?, ?)`)
    .bind(id, `wa-${id.toLowerCase()}@example.test`, phone, now, now)
    .run();
  return id;
}

const SECRET = "wa-consent-secret";
const PHONE_ID = "106540352242999";
const SITE = "https://www.example.test";
const waEnv = {
  ...env,
  WHATSAPP_APP_SECRET: SECRET,
  WHATSAPP_PHONE_NUMBER_ID: PHONE_ID,
  WHATSAPP_ACCESS_TOKEN: "test-token",
  WHATSAPP_BUSINESS_ACCOUNT_ID: "411860302002999",
  FORM_ALLOWED_ORIGINS: SITE,
  TURNSTILE_SITE_KEY: "site-key-test",
} as Env;

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey as CryptoKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
});
async function auth(): Promise<Record<string, string>> {
  const t = await new SignJWT({ email: "team@example.test" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setSubject("user-1")
    .setIssuer("https://test-team.cloudflareaccess.com")
    .setAudience("test-aud")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
  return { "cf-access-jwt-assertion": t, "content-type": "application/json" };
}

/** Nachgebaute Graph API: merkt sich gesendete Nachrichten und angelegte Vorlagen. */
const sent: { url: string; body: Record<string, unknown> }[] = [];
let counter = 0;
const fakeGraph = async (url: string, init?: RequestInit) => {
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
  sent.push({ url, body });
  if (url.includes("/message_templates") && init?.method === "POST") return Response.json({ id: "9001", status: "PENDING", category: "UTILITY" });
  if (url.includes("/message_templates") && init?.method === "GET")
    return Response.json({
      data: [
        {
          id: "9001",
          name: "mc_terminvorschlag",
          language: "de",
          status: "APPROVED",
          category: "UTILITY",
          components: [
            { type: "BODY", text: "Guten Tag {{name}}, wir schlagen vor: {{termin}}. Passt das?" },
            { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "Passt" }] },
          ],
        },
        {
          id: "9002",
          name: "superchat_bild",
          language: "de",
          status: "APPROVED",
          category: "MARKETING",
          components: [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "Hallo {{1}}" }],
        },
      ],
    });
  if (url.endsWith("/messages")) return Response.json({ messages: [{ id: `wamid.out-${++counter}` }] });
  return Response.json({ success: true });
};
const provider = new RecordingMailProvider();
const app = createApp({ accessKeys: () => keys, whatsappFetch: fakeGraph, mailProvider: () => provider, verifyTurnstile: async () => true });
const uid = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);
const api = async (path: string, method = "GET", body?: unknown) =>
  app.request(`/api/admin/whatsapp${path}`, { method, headers: await auth(), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }, waEnv);

async function inbound(msg: Record<string, unknown>, userId: string, phone: string) {
  const raw = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "1",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { phone_number_id: PHONE_ID },
              contacts: [{ profile: { name: "Erika" }, wa_id: phone, user_id: userId }],
              messages: [{ from: phone, from_user_id: userId, id: `wamid.in-${uid()}`, timestamp: String(Math.floor(Date.now() / 1000)), ...msg }],
            },
          },
        ],
      },
    ],
  });
  const sig = await hmacSha256Hex(SECRET, new TextEncoder().encode(raw));
  return app.request("/webhooks/whatsapp", { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${sig}` }, body: raw }, waEnv);
}

const tick = () => runWhatsAppConsentTick(waEnv, { fetch: fakeGraph });

async function approveConsentTemplate() {
  await env.DB.prepare(
    `INSERT OR REPLACE INTO wa_templates (id, meta_id, name, language, category, status, param_format, body, footer, buttons, variables, fallbacks, sendable, created_at)
     VALUES ('01JTEMPLATECONSENT000000AA', '7001', 'mc_einwilligung', 'de', 'UTILITY', 'APPROVED', 'NAMED', 'Guten Tag {{name}}, dürfen wir per WhatsApp?', NULL,
             '["Ja, gerne","Nein danke"]', '["name"]', '{"name":"liebe Kundin, lieber Kunde"}', 1, '2026-12-30T00:00:00.000Z')`,
  ).run();
}

describe("WhatsApp – Einwilligung", () => {
  it("Formular-Häkchen → Bestätigung per Vorlage → Knopf „Ja, gerne“ → eingewilligt + Dank; „Stopp“ widerruft", async () => {
    await tick(); // Lesemarke setzen
    const put = await api("/consent", "PUT", { enabled: true });
    expect(put.status).toBe(200);
    await approveConsentTemplate();

    // Formular zeigt das Häkchen
    const page = await app.request("/f/anfrage", {}, waEnv);
    expect(await page.text()).toContain('name="whatsapp"');

    const phoneLocal = `0170${Math.floor(1_000_000 + Math.random() * 8_999_999)}`;
    const e164 = `+49${phoneLocal.slice(1)}`;
    const lastName = `Wa${uid()}`;
    const res = await app.request(
      "/f/lead",
      {
        method: "POST",
        headers: { origin: SITE, "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" },
        body: JSON.stringify({ turnstileToken: "ok", lastName, firstName: "Erika", phone: phoneLocal, whatsapp: true }),
      },
      waEnv,
    );
    expect(res.status).toBe(200);
    const contact = await env.DB.prepare(`SELECT id FROM contacts WHERE last_name = ?`).bind(lastName).first<{ id: string }>();
    expect(contact).toBeTruthy();
    // Wunsch festgehalten (mit IP), aber noch KEINE Einwilligung
    expect(await countRows("consents", "contact_id = ? AND channel = 'whatsapp' AND action = 'requested' AND ip_address = '203.0.113.9'", contact!.id)).toBe(1);
    const req = await env.DB.prepare(`SELECT id, status FROM wa_consent_requests WHERE contact_id = ?`).bind(contact!.id).first<{ id: string; status: string }>();
    expect(req?.status).toBe("pending");

    // Takt sendet die Vorlage mit Namen
    sent.length = 0;
    const r1 = await tick();
    expect(r1.sent).toBeGreaterThanOrEqual(1);
    const tpl = sent.find((s) => s.url.endsWith("/messages") && s.body.to === e164);
    expect(tpl?.body.type).toBe("template");
    expect(JSON.stringify(tpl?.body.template)).toContain('"parameter_name":"name","text":"Erika ' + lastName + '"');
    const after = await env.DB.prepare(`SELECT status, wamid, thread_id FROM wa_consent_requests WHERE id = ?`).bind(req!.id).first<{ status: string; wamid: string; thread_id: string }>();
    expect(after?.status).toBe("sent");
    const th = await env.DB.prepare(`SELECT consent_status, contact_id FROM wa_threads WHERE id = ?`).bind(after!.thread_id).first<{ consent_status: string; contact_id: string }>();
    expect(th).toEqual({ consent_status: "requested", contact_id: contact!.id });

    // Kunde tippt „Ja, gerne“
    const user = `DE.${uid()}`;
    expect((await inbound({ type: "button", context: { id: after!.wamid }, button: { text: "Ja, gerne", payload: "Ja, gerne" } }, user, e164.slice(1))).status).toBe(200);
    sent.length = 0;
    const r2 = await tick();
    expect(r2.signals).toBe(1);
    expect(r2.replies).toBe(1);
    expect((await env.DB.prepare(`SELECT consent_status, consent_method FROM wa_threads WHERE id = ?`).bind(after!.thread_id).first())).toEqual({
      consent_status: "granted",
      consent_method: "whatsapp_button",
    });
    expect(await countRows("consents", "contact_id = ? AND channel = 'whatsapp' AND action = 'confirmed'", contact!.id)).toBe(1);
    expect(sent.some((s) => s.body.type === "text" && String((s.body.text as { body: string }).body).startsWith("Vielen Dank"))).toBe(true);

    // Vorlage von Hand senden: geht jetzt (Einwilligung da), fehlende freie Variable wird gemeldet
    expect((await api("/templates/sync", "POST")).status).toBe(200);
    const list = (await (await api("/templates")).json()) as { templates: { id: string; name: string; sendable: boolean; variables: string[] }[] };
    const termin = list.templates.find((t) => t.name === "mc_terminvorschlag")!;
    expect(termin.variables).toEqual(["name", "termin"]);
    expect(list.templates.find((t) => t.name === "superchat_bild")?.sendable).toBe(false);
    const miss = await api(`/contacts/${contact!.id}/template`, "POST", { templateId: termin.id, values: {}, confirm: true });
    expect(miss.status).toBe(409);
    expect(((await miss.json()) as { missing: string[] }).missing).toEqual(["termin"]);
    const ok = await api(`/contacts/${contact!.id}/template`, "POST", { templateId: termin.id, values: { termin: "Mo 10 Uhr" }, confirm: true });
    expect(ok.status).toBe(200);

    // „Stopp“ → widerrufen + Sperrliste; danach keine Vorlage mehr
    await inbound({ type: "text", text: { body: "STOPP" } }, user, e164.slice(1));
    await tick();
    expect((await env.DB.prepare(`SELECT consent_status FROM wa_threads WHERE id = ?`).bind(after!.thread_id).first())).toEqual({ consent_status: "revoked" });
    expect(await countRows("suppressions", "channel = 'whatsapp' AND address = ?", e164)).toBe(1);
    const blocked = await api(`/contacts/${contact!.id}/template`, "POST", { templateId: termin.id, values: { termin: "Mo 10 Uhr" }, confirm: true });
    expect(((await blocked.json()) as { error: string }).error).toBe("suppressed");
  });

  it("Link-Text, Zustimmung im Chat per Knopf und Vermerk von Hand", async () => {
    await tick();
    const settings = (await (await api("/consent")).json()) as { settings: { linkText: string }; link: string };
    expect(settings.link).toMatch(/^https:\/\/wa\.me\/499761779960\?text=/);

    // Bestandskunde schickt den vorbereiteten Text
    const phoneA = `49171${Math.floor(1_000_000 + Math.random() * 8_999_999)}`;
    await inbound({ type: "text", text: { body: settings.settings.linkText } }, `DE.${uid()}`, phoneA);
    expect((await tick()).signals).toBe(1);
    expect(await env.DB.prepare(`SELECT consent_status, consent_method FROM wa_threads WHERE wa_phone = ?`).bind(`+${phoneA}`).first()).toEqual({
      consent_status: "granted",
      consent_method: "link",
    });

    // Kunde schreibt, Team fragt im Chat (kostenlose Knöpfe), Kunde sagt Nein
    const phoneB = `49172${Math.floor(1_000_000 + Math.random() * 8_999_999)}`;
    const userB = `DE.${uid()}`;
    await inbound({ type: "text", text: { body: "Hallo, kurze Frage" } }, userB, phoneB);
    const thread = await env.DB.prepare(`SELECT id FROM wa_threads WHERE wa_phone = ?`).bind(`+${phoneB}`).first<{ id: string }>();
    sent.length = 0;
    const ask = await api(`/threads/${thread!.id}/consent/ask`, "POST", {});
    expect(ask.status).toBe(200);
    const askBody = (await ask.json()) as { via: string; requestId: string };
    expect(askBody.via).toBe("buttons");
    expect(sent[0]?.body.type).toBe("interactive");
    await inbound({ type: "interactive", interactive: { type: "button_reply", button_reply: { id: `mc-consent-no:${askBody.requestId}`, title: "Nein danke" } } }, userB, phoneB);
    await tick();
    expect(await env.DB.prepare(`SELECT consent_status FROM wa_threads WHERE id = ?`).bind(thread!.id).first()).toEqual({ consent_status: "declined" });

    // Vermerk von Hand im Kontaktfenster (Telefon) – Notiz Pflicht
    const c = await insertContact(`+49173${Math.floor(1_000_000 + Math.random() * 8_999_999)}`);
    expect((await api(`/contacts/${c}/consent`, "PUT", { status: "granted", method: "phone", note: "" })).status).toBe(400);
    expect((await api(`/contacts/${c}/consent`, "PUT", { status: "granted", method: "phone", note: "Am Telefon am 30.12. zugestimmt" })).status).toBe(200);
    const info = (await (await api(`/contacts/${c}`)).json()) as { threads: { consent_status: string; consent_method: string; consent_by: string }[]; consentHistory: unknown[] };
    expect(info.threads[0]).toMatchObject({ consent_status: "granted", consent_method: "phone", consent_by: "team@example.test" });
    expect(info.consentHistory.length).toBe(1);
    // Festnetz geht nicht
    const land = await insertContact("+499761779960");
    expect(((await (await api(`/contacts/${land}/consent`, "PUT", { status: "granted", method: "phone", note: "Am Telefon zugestimmt" })).json()) as { error: string }).error).toBe("no_mobile");
  });

  it("Vorlage anlegen prüft Regeln und reicht bei Meta ein", async () => {
    const bad = await api("/templates", "POST", { name: "Termin!", body: "{{x}}" });
    expect(bad.status).toBe(400);
    sent.length = 0;
    const ok = await api("/templates", "POST", {
      name: `mc_test_${uid().toLowerCase().replace(/[^a-z]/g, "a")}`,
      category: "UTILITY",
      body: "Guten Tag {{name}}, Ihr Termin: {{termin}}. Bis bald!",
      footer: "Müller systems GmbH",
      buttons: ["Passt", "Bitte anrufen"],
    });
    expect(ok.status).toBe(200);
    const call = sent.find((s) => s.url.includes("/message_templates"));
    expect(call?.body).toMatchObject({ language: "de", category: "UTILITY", parameter_format: "NAMED" });
    expect(JSON.stringify(call?.body.components)).toContain('"param_name":"termin"');
  });
});
