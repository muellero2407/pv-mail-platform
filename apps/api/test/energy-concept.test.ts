import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { RecordingMailProvider } from "./helpers.js";

const SITE = "https://www.example.test";
const OWN = "https://go.example.test";
const ecEnv = { ...env, FORM_ALLOWED_ORIGINS: SITE, TURNSTILE_SITE_KEY: "site-key-test", LEAD_NOTIFY_EMAIL: "vertrieb@example.test" };
const uid = () => crypto.randomUUID().slice(0, 8);

const answers = {
  building_type: "single_family", current_situation: "first_pv", q_autarky: 5, q_backup: 4, backup_scope: "important_appliances",
  q_roof: 4, sizing_strategy: "future_demand", q_economy: 4, q_storage: 5, storage_functions: ["night_use"], q_innovation: 2,
  q_ems: 4, q_dynamic: 3, q_monitoring: 4, q_sustainability: 3, q_quality: 5, q_future: 4, q_comfort: 4,
  investment_strategy: "quality_security", annual_consumption: "5000_10000", technologies: { ev: "planned", heat_pump: "present" },
  timeframe: "6m", pref_focus: "understandable_security", pref_decision: "guarantees_partner", pref_report: "personal_meeting",
};

function setup() {
  const provider = new RecordingMailProvider();
  const app = createApp({ mailProvider: () => provider, verifyTurnstile: async (_s, token) => token === "ok-token" });
  const post = (path: string, body: unknown, origin = OWN) =>
    app.request(path, { method: "POST", headers: { origin, "content-type": "application/json", "cf-connecting-ip": "203.0.113.7" }, body: JSON.stringify(body) }, ecEnv);
  return { app, provider, post };
}

describe("Energiekonzept-Konfigurator", () => {
  it("liefert Seite, Schrift und Bilder – ohne internen Beratungstyp", async () => {
    const { app } = setup();
    const res = await app.request("/f/energiekonzept?embed=1&gclid=abc123&utm_source=google", {}, ecEnv);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('id="ec-config"');
    expect(html).toContain('"gclid":"abc123"');
    expect(html).toContain('class="embed"');
    expect(html).not.toMatch(/Macher|Analytiker|Netzwerker/);
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain(`frame-ancestors 'self' ${SITE}`);
    expect(csp).toMatch(/script-src 'nonce-[0-9a-f]+'/);
    expect((await app.request("/f/fonts/barlow-condensed-800.woff2", {}, ecEnv)).headers.get("content-type")).toBe("font/woff2");
    expect((await app.request("/f/ek/logo.png", {}, ecEnv)).headers.get("content-type")).toBe("image/png");
    expect((await app.request("/f/ek/haus.jpg", {}, ecEnv)).status).toBe(200);
    expect((await app.request("/f/ek/x.svg", {}, ecEnv)).status).toBe(404);
  });

  it("wertet Antworten aus, ohne etwas zu speichern oder den Typ preiszugeben", async () => {
    const { post } = setup();
    expect((await post("/f/energiekonzept/auswertung", { answers }, "https://boese.example")).status).toBe(403);
    const res = await post("/f/energiekonzept/auswertung", { answers });
    expect(res.status).toBe(200);
    const r = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(r).sort()).toEqual(["profile", "recommendations", "summary"]);
    expect(JSON.stringify(r)).not.toMatch(/persona|"A"|Macher/);
  });

  it("speichert die Anfrage, den Beratungstyp am Kontakt und schickt das Ergebnis per Mail", async () => {
    const { post, provider } = setup();
    const email = `ek-${uid()}@example.test`;
    const submissionId = `ek-${uid()}-${uid()}`;
    const base = { submissionId, answers, firstName: "Erika", lastName: "Beispiel", email, postalCode: "97631", wantsConsultation: true, turnstileToken: "ok-token", tracking: { gclid: "Cj0-test" } };

    expect((await post("/f/energiekonzept/anfrage", { ...base, turnstileToken: "falsch" })).status).toBe(400);
    const noConsent = await post("/f/energiekonzept/anfrage", base);
    expect(noConsent.status).toBe(400);
    expect(await noConsent.json()).toMatchObject({ error: "consent_required" });
    expect((await post("/f/energiekonzept/anfrage", { ...base, consent: true, postalCode: "976" })).status).toBe(400);

    const ok = await post("/f/energiekonzept/anfrage", { ...base, consent: true });
    expect(ok.status).toBe(200);
    const lead = await env.DB.prepare(`SELECT * FROM leads WHERE source = 'landingpage' AND external_lead_id = ?`).bind(submissionId).first<Record<string, string>>();
    expect(lead).toMatchObject({ form_name: "energiekonzept", click_id: "Cj0-test", click_id_type: "gclid" });
    const raw = JSON.parse(lead!.raw_payload!) as { answers: Record<string, string>; message: string; energyConcept: Record<string, any> };
    expect(raw.answers["Interesse"]).toContain("Photovoltaik");
    expect(raw.answers["Beratungswunsch"]).toBe("ja");
    expect(raw.answers["Unabhängigkeit"]).toBe("Sehr wichtig");
    expect(JSON.stringify(raw.answers)).not.toMatch(/Beständige|Macher/);
    expect(raw.energyConcept.persona.primary).toBe("C");
    expect(raw.energyConcept.consent).toMatchObject({ given: true });
    // Kurze Nachricht mit Stichpunkten statt Fließtext
    expect(raw.message).toMatch(/^Energiekonzept über die Website erstellt\.\n\n• Beratungsgespräch: gewünscht/);
    expect(raw.message).toContain("• Besonders wichtig: ");
    expect(raw.message).not.toContain("das berechnen wir gerne");

    // Cockpit: Anfrage mit Stichpunkten, Profil und Empfehlungen – ohne Beratungstyp
    const devEnv = { ...ecEnv, ENVIRONMENT: "development", DEV_ACCESS_EMAIL: "team@example.test" } as typeof env;
    const { app } = setup();
    const detail = (await (
      await app.request(`http://localhost/api/admin/leads/${lead!.id}`, { headers: { "cf-access-jwt-assertion": "dev" } }, devEnv)
    ).json()) as { lead: { energy: { facts: { label: string; value: string }[]; profile: unknown[]; recommendations: { tier: number }[]; summary: string } } };
    expect(detail.lead.energy.facts[0]).toEqual({ label: "Beratungsgespräch", value: "gewünscht" });
    expect(detail.lead.energy.profile).toHaveLength(8);
    expect(detail.lead.energy.recommendations.some((r) => r.tier === 1)).toBe(true);
    expect(detail.lead.energy.summary).toContain("das berechnen wir gerne");
    expect(JSON.stringify(detail)).not.toMatch(/Beständige|Macher|persona/);

    const contact = await env.DB.prepare(`SELECT status, energy_type, energy_data FROM contacts WHERE id = ?`).bind(lead!.contact_id).first<Record<string, string>>();
    expect(contact).toMatchObject({ status: "none", energy_type: "C" });
    expect(JSON.parse(contact!.energy_data!).leadId).toBe(lead!.id);

    const toCustomer = provider.sent.find((m) => m.to === email);
    expect(toCustomer?.subject).toBe("Ihr persönliches Energiekonzept");
    expect(toCustomer?.html).toContain("Batteriespeichersystem");
    expect(toCustomer?.html).not.toMatch(/Beständige|Macher/);
    const toTeam = provider.sent.find((m) => m.to === "vertrieb@example.test");
    expect(toTeam?.text).toContain("Beratungswunsch: ja");
    expect(toTeam?.text).not.toMatch(/Beständige/);

    // Doppelt abgeschickt: keine zweite Anfrage, keine zweite Mail
    const count = provider.sent.length;
    expect((await post("/f/energiekonzept/anfrage", { ...base, consent: true })).status).toBe(200);
    expect(provider.sent.length).toBe(count);
  });
});
