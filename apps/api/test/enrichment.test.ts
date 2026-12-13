import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { emailType, emailTypoSuggestion, interestsFromAnswers, leadChannel, phoneType } from "@pv/shared";
import { enrichContacts, runEnrichmentTick } from "../src/enrichment/engine.js";
import { ingestLead } from "../src/leads/service.js";
import { countRecipients } from "../src/segments/query.js";
import type { Env } from "../src/env.js";

describe("Anreicherung: Regeln", () => {
  it("erkennt E-Mail-, Telefon-Art, Tippfehler, Kanal und Interessen", () => {
    expect(emailType("max@gmx.de")).toBe("private");
    expect(emailType("Info@Solar-Firma.de")).toBe("role");
    expect(emailType("m.mueller@solar-firma.de")).toBe("business");
    expect(emailType("kaputt")).toBeNull();
    expect(emailTypoSuggestion("max@gmial.com")).toBe("max@gmail.com");
    expect(emailTypoSuggestion("max@gmail.com")).toBeNull();
    expect(phoneType("+491701234567")).toBe("mobile");
    expect(phoneType("+499761123456")).toBe("landline");
    expect(phoneType("+43664123456")).toBe("foreign");
    expect(phoneType(null)).toBeNull();
    expect(leadChannel("landingpage", "gclid", {})).toBe("google_ads");
    expect(leadChannel("landingpage", null, { utm_source: "facebook", utm_medium: "paid_social" })).toBe("meta_ads");
    expect(leadChannel("landingpage", null, { utm_source: "newsletter", utm_medium: "email" })).toBe("website");
    const list = ["Photovoltaik", "Stromspeicher", "Wallbox", "Wärmepumpe"];
    expect(interestsFromAnswers({ Interesse: "Photovoltaik, Wärmepumpe" }, list)).toEqual(["Photovoltaik", "Wärmepumpe"]);
    expect(interestsFromAnswers({ "Wofür interessieren Sie sich?": "PV mit Speicher" }, list).sort()).toEqual(["Photovoltaik", "Stromspeicher"]);
    // Freitext-Nachrichten werden nicht ausgewertet.
    expect(interestsFromAnswers({ Nachricht: "Ich habe schon eine Wärmepumpe" }, list)).toEqual([]);
  });
});

describe("Anreicherung: Kontakte", () => {
  it("stuft Kontakte ein, übernimmt Interessen und gibt Hinweise ohne Photovate zu überschreiben", async () => {
    const e = env as Env;
    const u = crypto.randomUUID().slice(0, 8);
    const iso = new Date().toISOString();
    await runEnrichmentTick(e); // erster Lauf setzt den Cursor

    // Neue Anfrage mit Google-Klick und Interesse → Interessent, Erstkontakt Google Ads, Merkmal.
    const r = await ingestLead(env.DB, {
      source: "landingpage",
      externalLeadId: `ext-${u}`,
      isTest: false,
      contact: { email: `neu-${u}@gmx.de`, phone: "+491701112233", firstName: "Nina", postalCode: "97631" },
      clickId: "Cj0KCQ-test-gclid-123",
      clickIdType: "gclid",
      rawPayload: { answers: { Interesse: "Wärmepumpe" } },
    } as never, new Date().toISOString());
    expect(r.status).toBe("stored");
    const lead = r as { contactId: string };
    const tags = await env.DB.prepare(`SELECT t.name FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.contact_id = ?`).bind(lead.contactId).all<{ name: string }>();
    expect(tags.results.map((t) => t.name)).toContain("Interesse: Wärmepumpe");

    // Photovate-Kontakt mit Projekt in Auftragsstatus, Anfrage mit anderer Telefonnummer.
    const pv = `pv-${u}`;
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO contacts (id, photovate_id, email, phone, city, status, source, created_at, updated_at) VALUES (?, ?, ?, '09761 12345', 'Bad Königshofen', 'subscribed', 'photovate', ?, ?)`).bind(pv, `pvid-${u}`, `info@firma-${u}.de`, "2026-01-01T00:00:00.000Z", iso),
      env.DB.prepare(`INSERT INTO crm_deals (id, photovate_id, photovate_contact_id, contact_id, status_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(`d-${u}`, `pd-${u}`, `pvid-${u}`, pv, `won-${u}`, iso, iso),
      env.DB.prepare(`INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('attribution', ?, ?, 'test') ON CONFLICT (key) DO UPDATE SET value = excluded.value`).bind(JSON.stringify({ orderStatusIds: [`won-${u}`], leadDays: 30, dealDays: 90 }), iso),
    ]);
    await ingestLead(env.DB, {
      source: "landingpage",
      externalLeadId: `ext2-${u}`,
      isTest: false,
      contact: { email: `info@firma-${u}.de`, phone: "0170 9998877", city: "Bad Königshofen" },
      rawPayload: {},
    } as never, new Date().toISOString());
    const before = await env.DB.prepare(`SELECT phone FROM contacts WHERE id = ?`).bind(pv).first<{ phone: string }>();
    expect(before!.phone).toBe("09761 12345"); // Photovate bleibt unverändert

    await enrichContacts(env.DB, [lead.contactId, pv]);
    const row = (id: string) =>
      env.DB.prepare(`SELECT lifecycle_stage, first_channel, email_type, phone_type, last_activity_at, enrichment FROM contacts WHERE id = ?`).bind(id).first<Record<string, string>>();
    const a = await row(lead.contactId);
    expect(a).toMatchObject({ lifecycle_stage: "lead", first_channel: "google_ads", email_type: "private", phone_type: "mobile" });
    expect(a!.last_activity_at).toBeTruthy();
    const b = await row(pv);
    expect(b).toMatchObject({ lifecycle_stage: "customer", first_channel: "photovate", email_type: "role", phone_type: "landline" });
    const info = JSON.parse(b!.enrichment ?? "{}") as { suggestions: { field: string; value: string }[] };
    expect(info.suggestions).toEqual([expect.objectContaining({ field: "phone", value: "0170 9998877" })]); // Stadt gleich → kein Hinweis

    // Zielgruppen-Felder.
    expect(await countRecipients(env.DB, { version: 1, match: "all", rules: [{ field: "lifecycle_stage", op: "any", values: ["customer"] }, { field: "postal_code", op: "none", values: ["0"] }] })).toBeGreaterThanOrEqual(1);
    expect(
      await countRecipients(env.DB, { version: 1, match: "all", rules: [{ field: "active_within", op: "any", values: ["30"] }, { field: "email_type", op: "any", values: ["private"] }] }),
    ).toBeGreaterThanOrEqual(0);
  });
});

describe("Anreicherung: Umkreis", () => {
  it("ermittelt Landkreis und Entfernung zum Firmensitz aus der PLZ", async () => {
    const { distanceKm, germanPostalCode } = await import("../src/enrichment/engine.js");
    expect(germanPostalCode("97421", null)).toBe("97421");
    expect(germanPostalCode("D-97421", "Deutschland")).toBe("97421");
    expect(germanPostalCode("1010", "AT")).toBeNull();
    expect(germanPostalCode("97421", "Österreich")).toBeNull();
    expect(Math.round(distanceKm(50.3008, 10.4689, 50.3008, 10.4689))).toBe(0);

    const u = crypto.randomUUID().slice(0, 8);
    const iso = new Date().toISOString();
    const near = `near-${u}`;
    const unknown = `unk-${u}`;
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO contacts (id, email, postal_code, status, created_at, updated_at) VALUES (?, ?, '97421', 'subscribed', ?, ?)`).bind(near, `${near}@example.test`, iso, iso),
      env.DB.prepare(`INSERT INTO contacts (id, email, postal_code, country, status, created_at, updated_at) VALUES (?, ?, '1010', 'AT', 'subscribed', ?, ?)`).bind(unknown, `${unknown}@example.test`, iso, iso),
    ]);
    await enrichContacts(env.DB, [near, unknown]);
    const n = await env.DB.prepare(`SELECT geo_district, geo_state, distance_km FROM contacts WHERE id = ?`).bind(near).first<{ geo_district: string; geo_state: string; distance_km: number }>();
    expect(n).toMatchObject({ geo_district: "Kreisfreie Stadt Schweinfurt", geo_state: "Bayern" });
    expect(n!.distance_km).toBeGreaterThan(25);
    expect(n!.distance_km).toBeLessThan(40);
    const x = await env.DB.prepare(`SELECT geo_district, distance_km FROM contacts WHERE id = ?`).bind(unknown).first();
    expect(x).toMatchObject({ geo_district: null, distance_km: null });

    const within = (km: string, op: "any" | "none" = "any") =>
      countRecipients(env.DB, { version: 1, match: "all", rules: [{ field: "distance", op, values: [km] }, { field: "postal_code", op: "any", values: ["97421", "1010"] }] });
    expect(await within("50")).toBeGreaterThanOrEqual(1);
    const in25 = await within("25");
    const notIn25 = await within("25", "none");
    expect(notIn25 - in25).toBeGreaterThanOrEqual(2); // Schweinfurt und Wien liegen außerhalb von 25 km
  });
});

describe("Anreicherung: Fahrstrecke (OpenRouteService)", () => {
  it("fragt fehlende PLZ einmal ab, speichert Fahrzeit und pausiert bei Fehlern", async () => {
    const { runEnrichmentTick: tick } = await import("../src/enrichment/engine.js");
    const u = crypto.randomUUID().slice(0, 8);
    const iso = new Date().toISOString();
    const id = `drive-${u}`;
    await env.DB.prepare(`INSERT INTO contacts (id, email, postal_code, status, created_at, updated_at) VALUES (?, ?, '97616', 'subscribed', ?, ?)`).bind(id, `${id}@example.test`, iso, iso).run();
    await env.DB.prepare(`DELETE FROM settings WHERE key = 'geo_routing'`).run();

    const calls: { url: string; init?: RequestInit }[] = [];
    let fail = false;
    const fetchFn = async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (fail) return new Response(JSON.stringify({ error: { message: "Quota exceeded" } }), { status: 429 });
      const body = JSON.parse(String(init!.body)) as { locations: number[][]; destinations: number[] };
      return new Response(JSON.stringify({ durations: [body.destinations.map((d) => (d === 1 ? 1500 : 3000))], distances: [body.destinations.map(() => 23.44)] }), { status: 200 });
    };

    // Ohne Schlüssel: keine Anfrage.
    await tick(env as Env, new Date(), fetchFn);
    expect(calls.length).toBe(0);

    const e = { ...env, ORS_API_KEY: "test-key" } as Env;
    const r = await tick(e, new Date(), fetchFn);
    expect(r.routed).toBeGreaterThanOrEqual(1);
    expect(calls[0]!.url).toBe("https://api.heigit.org/openrouteservice/v2/matrix/driving-car/json");
    expect((calls[0]!.init!.headers as Record<string, string>).Authorization).toBe("test-key");
    const sent = JSON.parse(String(calls[0]!.init!.body)) as Record<string, unknown>;
    expect(sent).toMatchObject({ sources: [0], metrics: ["distance", "duration"], units: "km" });
    expect(JSON.stringify(sent)).not.toContain("@"); // keine Kontaktdaten
    const route = await env.DB.prepare(`SELECT drive_km, drive_min FROM postal_routes WHERE origin_plz = '97631' AND plz = '97616'`).first<{ drive_km: number; drive_min: number }>();
    expect(route!.drive_km).toBe(23.4);
    expect([25, 50]).toContain(route!.drive_min);
    for (let i = 0; i < 40; i++) {
      await tick(e, new Date(), fetchFn);
      const c = await env.DB.prepare(`SELECT drive_min FROM contacts WHERE id = ?`).bind(id).first<{ drive_min: number | null }>();
      if (c?.drive_min != null) break;
    }
    const c = await env.DB.prepare(`SELECT drive_km, drive_min FROM contacts WHERE id = ?`).bind(id).first<{ drive_km: number; drive_min: number }>();
    expect(c!.drive_km).toBe(23.4);
    expect(await countRecipients(env.DB, { version: 1, match: "all", rules: [{ field: "drive_time", op: "any", values: ["60"] }, { field: "postal_code", op: "any", values: ["97616"] }] })).toBeGreaterThanOrEqual(1);

    // Neue PLZ + Fehler → Pause, Fehlermeldung gespeichert, keine weitere Anfrage während der Pause.
    await env.DB.prepare(`INSERT INTO contacts (id, email, postal_code, status, created_at, updated_at) VALUES (?, ?, '97618', 'none', ?, ?)`).bind(`d2-${u}`, `d2-${u}@example.test`, iso, iso).run();
    fail = true;
    const before = calls.length;
    await tick(e, new Date(), fetchFn);
    expect(calls.length).toBe(before + 1);
    await tick(e, new Date(), fetchFn);
    expect(calls.length).toBe(before + 1);
    const st = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'geo_routing'`).first<{ value: string }>();
    expect(JSON.parse(st!.value)).toMatchObject({ lastError: expect.stringContaining("Kontingent") });
  });
});
