import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { parseGoogleAdsJson, toParsedLead } from "../src/leads/google-ads.js";
import { countRows, insertContact } from "./helpers.js";

const KEY = "geheimer-google-key-123";
const testEnv = { ...env, GOOGLE_ADS_LEAD_KEY: `alter-key, ${KEY}` };
let n = 0;
const uid = () => `${Date.now().toString(36)}${(n++).toString(36)}`;

function payload(over: Record<string, unknown> = {}, email = `lead-${uid()}@example.test`) {
  return {
    lead_id: `TeSter-${uid()}`,
    api_version: "1.0",
    form_id: 40000000000,
    campaign_id: 12345678901,
    google_key: KEY,
    is_test: false,
    gcl_id: "EAIaIQobChMI-test",
    user_column_data: [
      { column_name: "Full Name", string_value: "Erika Maria Musterfrau", column_id: "FULL_NAME" },
      { column_name: "User Email", string_value: ` ${email.toUpperCase()} `, column_id: "EMAIL" },
      { column_name: "User Phone", string_value: "+49 170 1234567", column_id: "PHONE_NUMBER" },
      { column_name: "Postal Code", string_value: "12345", column_id: "POSTAL_CODE" },
      { column_name: "Wie groß ist Ihr Dach?", string_value: "ca. 80 m²", column_id: "" },
    ],
    ...over,
  };
}

const post = (body: unknown, e: object = testEnv) =>
  createApp().request(
    "/webhooks/google-ads/leads",
    { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) },
    e as unknown as typeof env,
  );

describe("Google-Ads-Lead-Webhook", () => {
  it("lehnt ab ohne Konfiguration, mit falschem Schlüssel und bei kaputtem JSON", async () => {
    expect((await post(payload(), env)).status).toBe(503);
    const wrong = await post(payload({ google_key: "falsch" }));
    expect(wrong.status).toBe(403);
    expect(await wrong.json()).toHaveProperty("message");
    expect((await post("{kaputt")).status).toBe(400);
    expect((await post(payload({ lead_id: undefined }))).status).toBe(400);
  });

  it("speichert den Lead, legt einen Kontakt ohne Einwilligung an und erkennt Wiederholungen", async () => {
    const email = `lead-${uid()}@example.test`;
    const body = payload({}, email);
    const res = await post(body);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({});

    const lead = await env.DB.prepare(`SELECT * FROM leads WHERE source = 'google_ads' AND external_lead_id = ?`)
      .bind(body.lead_id)
      .first<Record<string, string | number | null>>();
    expect(lead).toMatchObject({ form_id: "40000000000", campaign_id: "12345678901", click_id: "EAIaIQobChMI-test", click_id_type: "gclid", is_test: 0, status: "processed" });
    expect(String(lead!.raw_payload)).not.toContain(KEY);
    expect(String(lead!.raw_payload)).toContain("ca. 80 m²");

    const contact = await env.DB.prepare(`SELECT * FROM contacts WHERE id = ?`).bind(lead!.contact_id).first<Record<string, string | null>>();
    expect(contact).toMatchObject({ email, phone: "+491701234567", first_name: "Erika Maria", last_name: "Musterfrau", postal_code: "12345", status: "none", source: "google_ads" });
    expect(await countRows("consents", "contact_id = ?", lead!.contact_id)).toBe(0);
    expect(await countRows("events", "type = 'lead.received' AND contact_id = ?", lead!.contact_id)).toBe(1);

    // Erneute Zustellung: 200, aber kein zweiter Lead/Kontakt
    expect((await post(body)).status).toBe(200);
    expect(await countRows("leads", "external_lead_id = ?", body.lead_id)).toBe(1);
    expect(await countRows("contacts", "email = ?", email)).toBe(1);
  });

  it("Test-Leads werden gespeichert, legen aber keinen Kontakt an", async () => {
    const email = `test-${uid()}@example.test`;
    const body = payload({ is_test: true }, email);
    expect((await post(body)).status).toBe(200);
    const lead = await env.DB.prepare(`SELECT is_test, contact_id FROM leads WHERE external_lead_id = ?`).bind(body.lead_id).first();
    expect(lead).toEqual({ is_test: 1, contact_id: null });
    expect(await countRows("contacts", "email = ?", email)).toBe(0);
  });

  it("verknüpft bestehende Kontakte, ohne Status oder Photovate-Daten zu ändern", async () => {
    const email = `bestand-${uid()}@example.test`;
    const id = `01PVLEAD${uid().toUpperCase()}`;
    await insertContact(id, email, "subscribed");
    await env.DB.prepare(`UPDATE contacts SET photovate_id = ?, first_name = 'Alt' WHERE id = ?`).bind(`pv-${id}`, id).run();
    const body = payload({}, email);
    expect((await post(body)).status).toBe(200);
    const lead = await env.DB.prepare(`SELECT contact_id FROM leads WHERE external_lead_id = ?`).bind(body.lead_id).first<{ contact_id: string }>();
    expect(lead?.contact_id).toBe(id);
    const c = await env.DB.prepare(`SELECT status, first_name, phone FROM contacts WHERE id = ?`).bind(id).first();
    expect(c).toEqual({ status: "subscribed", first_name: "Alt", phone: null });
  });

  it("liest große IDs verlustfrei und ignoriert unbekannte Felder", () => {
    const p = parseGoogleAdsJson('{"lead_id":"x","form_id": 9007199254740993,"campaign_id":1,"neues_feld":{"a":1}}')!;
    expect(p.form_id).toBe("9007199254740993");
    const lead = toParsedLead(p);
    expect(lead).toMatchObject({ formId: "9007199254740993", campaignId: "1", isTest: false, marketingConsent: null });
  });
});

describe("Admin-Leadliste", () => {
  it("listet Leads mit Kontakt und blendet Test-Leads standardmäßig aus", async () => {
    const email = `liste-${uid()}@example.test`;
    await post(payload({}, email));
    await post(payload({ is_test: true }, `liste-test-${uid()}@example.test`));
    const headers = { "cf-access-jwt-assertion": "dev" };
    const devEnv = { ...testEnv, ENVIRONMENT: "development", DEV_ACCESS_EMAIL: "team@example.test" } as typeof env;
    const res = await createApp().request(`http://localhost/api/admin/leads?q=${encodeURIComponent(email)}`, { headers }, devEnv);
    expect(res.status).toBe(200);
    const data = (await res.json()) as { items: { email: string; is_test: number }[]; total: number; webhooks: { google_ads: string } };
    expect(data.total).toBe(1);
    expect(data.items[0]).toMatchObject({ email, is_test: 0 });
    expect(data.webhooks.google_ads).toMatch(/\/webhooks\/google-ads\/leads$/);
  });
});
