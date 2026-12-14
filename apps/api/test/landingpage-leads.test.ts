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

describe("Anfragen bearbeiten und löschen (Admin)", () => {
  const devEnv = { ...leadEnv, ENVIRONMENT: "development", DEV_ACCESS_EMAIL: "team@example.test" } as typeof env;
  const admin = (app: ReturnType<typeof createApp>, path: string, method = "GET", body?: unknown) =>
    app.request(
      `http://localhost/api/admin/leads${path}`,
      { method, headers: { "cf-access-jwt-assertion": "dev", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) },
      devEnv,
    );
  const leadOf = async (email: string) =>
    (await env.DB.prepare(`SELECT l.id, l.contact_id FROM leads l JOIN contacts c ON c.id = l.contact_id WHERE c.email = ?`).bind(email).first<{ id: string; contact_id: string }>())!;

  it("zeigt die Anfrage, bearbeitet Angaben und Nachricht und passt einen Kontakt nur bei uns an", async () => {
    const { app } = setup();
    const email = `edit-${uid()}@example.test`;
    expect((await send(app, { email, firstName: "Agust", lastName: "Tester", postalCode: "97631", message: "Hallo" })).status).toBe(200);
    const { id, contact_id } = await leadOf(email);

    const detail = (await (await admin(app, `/${id}`)).json()) as { lead: { fields: Record<string, string | null>; message: string }; contact: { id: string } };
    expect(detail.lead.fields).toMatchObject({ email, first_name: "Agust", postal_code: "97631" });
    expect(detail.lead.message).toBe("Hallo");
    expect(detail.contact.id).toBe(contact_id);

    expect((await admin(app, `/${id}`, "PUT", { email: "kaputt" })).status).toBe(400);
    expect((await admin(app, `/${id}`, "PUT", { email: null, phone: null })).status).toBe(400);

    const newEmail = `edit-neu-${uid()}@example.test`;
    const res = await admin(app, `/${id}`, "PUT", { first_name: "August", email: newEmail.toUpperCase(), phone: "0170 1234567", message: "Hallo, bitte Rückruf" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, contactUpdated: true, messageChanged: true });
    const c = await env.DB.prepare(`SELECT first_name, email, phone FROM contacts WHERE id = ?`).bind(contact_id).first();
    expect(c).toMatchObject({ first_name: "August", email: newEmail, phone: "+491701234567" });
    const again = (await (await admin(app, `/${id}`)).json()) as { lead: { fields: Record<string, string>; message: string; edited: { by: string } } };
    expect(again.lead.fields.first_name).toBe("August");
    expect(again.lead.message).toBe("Hallo, bitte Rückruf");
    expect(again.lead.edited.by).toBe("team@example.test");
    expect(await countRows("events", "type = 'lead.edited' AND contact_id = ?", contact_id)).toBe(1);
  });

  it("ändert Photovate-Kontakte nicht und sperrt die E-Mail bei Einwilligung", async () => {
    const { app } = setup();
    const email = `pv-${uid()}@example.test`;
    await send(app, { email, firstName: "Petra" });
    const { id, contact_id } = await leadOf(email);
    await env.DB.prepare(`UPDATE contacts SET photovate_id = ? WHERE id = ?`).bind(`pv-${uid()}`, contact_id).run();
    const res = await admin(app, `/${id}`, "PUT", { first_name: "Petra-Maria" });
    expect(await res.json()).toMatchObject({ ok: true, contactUpdated: false, contactNote: "photovate" });
    expect(await env.DB.prepare(`SELECT first_name FROM contacts WHERE id = ?`).bind(contact_id).first()).toMatchObject({ first_name: "Petra" });

    const email2 = `abo-${uid()}@example.test`;
    await send(app, { email: email2 });
    const l2 = await leadOf(email2);
    await env.DB.prepare(`UPDATE contacts SET status = 'subscribed' WHERE id = ?`).bind(l2.contact_id).run();
    expect((await admin(app, `/${l2.id}`, "PUT", { email: `anders-${uid()}@example.test` })).status).toBe(409);
  });

  it("löscht die Anfrage, auf Wunsch samt Kontakt nur bei uns", async () => {
    const { app } = setup();
    const email = `del-${uid()}@example.test`;
    await send(app, { email });
    const { id, contact_id } = await leadOf(email);
    const res = await admin(app, `/${id}?contact=1`, "DELETE");
    expect(await res.json()).toMatchObject({ ok: true, contactDeleted: true });
    expect(await countRows("leads", "id = ?", id)).toBe(0);
    expect(await countRows("contacts", "id = ?", contact_id)).toBe(0);
    expect((await admin(app, `/${id}`)).status).toBe(404);

    // Photovate-Kontakt bleibt immer, nur die Anfrage geht.
    const email2 = `del-pv-${uid()}@example.test`;
    await send(app, { email: email2 });
    const l2 = await leadOf(email2);
    await env.DB.prepare(`UPDATE contacts SET photovate_id = ? WHERE id = ?`).bind(`pv-${uid()}`, l2.contact_id).run();
    expect((await admin(app, `/${l2.id}?contact=1`, "DELETE")).status).toBe(409);
    expect(await (await admin(app, `/${l2.id}`, "DELETE")).json()).toMatchObject({ ok: true, contactDeleted: false });
    expect(await countRows("contacts", "id = ?", l2.contact_id)).toBe(1);
    expect(await countRows("events", "type = 'lead.deleted' AND contact_id = ?", l2.contact_id)).toBe(1);
  });
});
