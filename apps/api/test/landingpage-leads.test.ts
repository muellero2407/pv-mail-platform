import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { normalizePhone } from "../src/leads/landingpage.js";
import { countRows, RecordingMailProvider } from "./helpers.js";

const SITE = "https://www.example.test";
const leadEnv = {
  ...env,
  FORM_ALLOWED_ORIGINS: SITE,
  TURNSTILE_SITE_KEY: "site-key-test",
  PRIVACY_POLICY_URL: "https://www.example.test/datenschutz",
  LEAD_NOTIFY_EMAIL: "vertrieb@example.test",
  LANDINGPAGE_LEAD_KEY: "server-key-123456",
};
const uid = () => crypto.randomUUID().slice(0, 8);

function setup() {
  const provider = new RecordingMailProvider();
  const app = createApp({ mailProvider: () => provider, verifyTurnstile: async (_s, token) => token === "ok-token" });
  return { app, provider };
}

const send = (app: ReturnType<typeof createApp>, body: Record<string, unknown>, origin = SITE) =>
  app.request(
    "/f/lead",
    {
      method: "POST",
      headers: { origin, "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", "user-agent": "Testbrowser/1.0" },
      body: JSON.stringify({ turnstileToken: "ok-token", ...body }),
    },
    leadEnv,
  );

describe("Website-Anfragen (Lead-Eingang)", () => {
  it("normalisiert Telefonnummern nach E.164", () => {
    expect(normalizePhone("0170 / 123 45-67")).toBe("+491701234567");
    expect(normalizePhone("0049 (89) 1234567")).toBe("+49891234567");
    expect(normalizePhone("+43 664 1234567")).toBe("+436641234567");
    expect(normalizePhone("12")).toBeNull();
    expect(normalizePhone("")).toBeNull();
  });

  it("prüft Herkunft, Spamschutz und Pflichtangaben", async () => {
    const { app } = setup();
    expect((await send(app, { email: `x-${uid()}@example.test` }, "https://boese.example")).status).toBe(403);
    expect((await send(app, { email: `x-${uid()}@example.test`, turnstileToken: "falsch" })).status).toBe(400);
    const none = await send(app, { lastName: "Ohne" });
    expect(none.status).toBe(400);
    expect(await none.json()).toMatchObject({ error: "contact_required" });
    // Honeypot: Erfolg vortäuschen, nichts speichern
    const email = `bot-${uid()}@example.test`;
    expect((await send(app, { email, website: "http://spam" })).status).toBe(200);
    expect(await countRows("contacts", "email = ?", email)).toBe(0);
  });

  it("speichert Lead mit Klick-ID und UTM, legt Kontakt ohne Einwilligung an und benachrichtigt das Team", async () => {
    const { app, provider } = setup();
    const email = `anfrage-${uid()}@example.test`;
    const submissionId = `sub-${uid()}-${uid()}`;
    const body = {
      submissionId,
      firstName: "Max",
      lastName: "Mustermann",
      email,
      phone: "0170 1234567",
      postalCode: "80331",
      city: "München",
      message: "Bitte um Rückruf wegen PV-Anlage.",
      answers: { Interesse: "Photovoltaik, Stromspeicher" },
      formName: "website",
      pageUrl: "https://www.example.test/photovoltaik",
      tracking: { gclid: "Cj0KCQ-test_gclid", utm_source: "google", utm_campaign: "pv-sommer" },
    };
    const res = await send(app, body);
    expect(res.status).toBe(200);
    const lead = await env.DB.prepare(`SELECT * FROM leads WHERE source = 'landingpage' AND external_lead_id = ?`).bind(submissionId).first<Record<string, string | number>>();
    expect(lead).toMatchObject({ click_id: "Cj0KCQ-test_gclid", click_id_type: "gclid", campaign_id: "pv-sommer", form_name: "website", is_test: 0 });
    expect(JSON.parse(String(lead!.utm))).toEqual({ utm_source: "google", utm_campaign: "pv-sommer" });
    const contact = await env.DB.prepare(`SELECT * FROM contacts WHERE id = ?`).bind(lead!.contact_id).first<Record<string, string>>();
    expect(contact).toMatchObject({ email, phone: "+491701234567", last_name: "Mustermann", status: "none", source: "landingpage" });
    expect(await countRows("consents", "contact_id = ?", lead!.contact_id)).toBe(0);

    expect(provider.sent).toHaveLength(1);
    const note = provider.sent[0]!;
    expect(note.to).toBe("vertrieb@example.test");
    expect(note.text).toContain("Bitte um Rückruf");
    expect(note.text).toContain("Interesse: Photovoltaik, Stromspeicher");

    // Doppelt abgeschickt (gleiche submissionId): kein zweiter Lead, keine zweite Mail
    expect((await send(app, body)).status).toBe(200);
    expect(await countRows("leads", "external_lead_id = ?", submissionId)).toBe(1);
    expect(provider.sent).toHaveLength(1);
  });

  it("startet bei gewünschtem Newsletter das Double-Opt-in", async () => {
    const { app, provider } = setup();
    const email = `nl-${uid()}@example.test`;
    expect((await send(app, { lastName: "Neu", email, newsletter: true })).status).toBe(200);
    const contact = await env.DB.prepare(`SELECT id, status FROM contacts WHERE email = ?`).bind(email).first<{ id: string; status: string }>();
    expect(contact?.status).toBe("pending");
    expect(await countRows("consents", "contact_id = ? AND action = 'requested'", contact!.id)).toBe(1);
    expect(await countRows("consents", "contact_id = ? AND action = 'confirmed'", contact!.id)).toBe(0);
    expect(provider.sent.map((m) => m.to)).toEqual(expect.arrayContaining([email, "vertrieb@example.test"]));
  });

  it("nimmt Anfragen von Servern nur mit Schlüssel an", async () => {
    const { app } = setup();
    const post = (key: string | null, e: object = leadEnv) =>
      app.request(
        "/webhooks/leads",
        { method: "POST", headers: { "content-type": "application/json", ...(key ? { "x-lead-key": key } : {}) }, body: JSON.stringify({ phone: "+4930123456", lastName: "Server" }) },
        e as typeof env,
      );
    expect((await post("server-key-123456", env)).status).toBe(503);
    expect((await post(null)).status).toBe(403);
    expect((await post("falsch")).status).toBe(403);
    expect((await post("server-key-123456")).status).toBe(200);
  });

  it("liefert das Anfrageformular mit übernommenen Tracking-Parametern", async () => {
    const { app } = setup();
    const res = await app.request("/f/anfrage?embed=1&source=website&gclid=abc123&utm_campaign=pv&page=https%3A%2F%2Fwww.example.test%2Fpv", {}, leadEnv);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Anfrage senden");
    expect(html).toContain('"gclid":"abc123"');
    expect(html).toContain("Datenschutzerklärung");
    expect(res.headers.get("content-security-policy")).toContain(`frame-ancestors 'self' ${SITE}`);
  });
});
