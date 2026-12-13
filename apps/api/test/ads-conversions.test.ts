import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, exportPKCS8, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { googleIngestBody, metaEventsJson, runConversionTick, type ConversionRow } from "../src/ads/conversions.js";
import type { Env } from "../src/env.js";

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;
let saJson: string;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey as CryptoKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
  const sa = await generateKeyPair("RS256", { extractable: true });
  saJson = JSON.stringify({ type: "service_account", client_email: "mc@projekt.iam.gserviceaccount.com", private_key: await exportPKCS8(sa.privateKey), token_uri: "https://oauth2.googleapis.com/token" });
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

interface Seen {
  url: string;
  init?: RequestInit;
}

describe("Werbe-Cockpit: Conversions zurückmelden", () => {
  it("meldet Anfrage, Projekt und Auftrag ohne Personendaten", async () => {
    const seen: Seen[] = [];
    let failGoogle = false;
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
    const fetchFn = async (url: string, init?: RequestInit): Promise<Response> => {
      seen.push({ url, init });
      if (url.startsWith("https://oauth2.googleapis.com/token")) return json({ access_token: "g-token" });
      if (url.includes("googleAds:search")) return json({ results: [{ conversionAction: { id: "777", name: "Auftrag (Import)", type: "UPLOAD_CLICKS" } }] });
      if (url === "https://datamanager.googleapis.com/v1/events:ingest")
        return failGoogle ? json({ error: { status: "INVALID_ARGUMENT", message: "kaputt" } }, 400) : json({ requestId: "r1" });
      if (url.includes("/events")) return json({ events_received: 1, fbtrace_id: "x" });
      return json({ error: { message: "unbekannt" } }, 404);
    };
    const app = createApp({ accessKeys: () => keys, adsFetch: fetchFn });
    const e = { ...env, META_ADS_ACCESS_TOKEN: "m-token", GOOGLE_ADS_SERVICE_ACCOUNT: saJson } as Env;
    const call = async (path: string, method = "GET", body?: unknown) =>
      app.request(`/api/admin${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, e);

    const u = crypto.randomUUID().slice(0, 8);
    const t0 = Date.now();
    const at = (ms: number) => new Date(t0 + ms).toISOString();
    await env.DB.prepare(`INSERT INTO ad_accounts (id, platform, external_id, name, currency, login_customer_id, active, created_at, updated_at) VALUES (?, 'google_ads', ?, 'G', 'EUR', NULL, 1, ?, ?)`)
      .bind(`gacc-${u}`, "4444444444", at(0), at(0))
      .run();
    const orderStatus = `won-${u}`;
    await env.DB.prepare(`INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('attribution', ?, ?, 't') ON CONFLICT (key) DO UPDATE SET value = excluded.value`)
      .bind(JSON.stringify({ orderStatusIds: [orderStatus], leadDays: 30, dealDays: 90 }), at(0))
      .run();

    // Auswahl der Conversion-Aktionen, unvollständige Einstellungen werden abgelehnt
    const actions = (await (await call(`/ads/conversions/google-actions?account=gacc-${u}`)).json()) as { items: { id: string }[] };
    expect(actions.items).toEqual([{ id: "777", name: "Auftrag (Import)" }]);
    expect((await call("/ads/conversions/settings", "PUT", { google: { enabled: true, accountId: `gacc-${u}`, actions: {} } })).status).toBe(400);
    expect((await call("/ads/conversions/settings", "PUT", { meta: { enabled: true } })).status).toBe(400);
    const saved = await call("/ads/conversions/settings", "PUT", {
      google: { enabled: true, accountId: `gacc-${u}`, actions: { project: "776", order: "777" } },
      meta: { enabled: true, datasetId: "998877665544", stages: { lead: true, project: false, order: true } },
    });
    expect(saved.status).toBe(200);
    expect((await call("/ads/conversions/test-google", "POST", {})).status).toBe(200);
    const testBody = JSON.parse(String(seen.filter((s) => s.url.includes("events:ingest")).pop()!.init!.body)) as { validateOnly?: boolean };
    expect(testBody.validateOnly).toBe(true);

    // Zwei Anfragen: Meta-Lead-Formular (17-stellige Lead-ID) und Website mit gclid – gleicher Kontakt
    const contactId = `conv-${u}`;
    await env.DB.prepare(`INSERT INTO contacts (id, email, status, created_at, updated_at) VALUES (?, ?, 'none', ?, ?)`).bind(contactId, `${contactId}@example.test`, at(0), at(0)).run();
    const metaLeadId = "12345678901234567";
    const addLead = async (id: string, source: string, ext: string, clickId: string | null, clickType: string | null, ms: number) => {
      await env.DB.prepare(
        `INSERT INTO leads (id, source, external_lead_id, click_id, click_id_type, utm, raw_payload, contact_id, status, received_at, updated_at)
         VALUES (?, ?, ?, ?, ?, '{}', '{}', ?, 'processed', ?, ?)`,
      )
        .bind(id, source, ext, clickId, clickType, contactId, at(ms), at(ms))
        .run();
      await env.DB.prepare(`INSERT INTO events (id, type, contact_id, data, occurred_at, created_at) VALUES (?, 'lead.received', ?, ?, ?, ?)`)
        .bind(`ev-${id}`, contactId, JSON.stringify({ leadId: id, source, isTest: false }), at(ms), at(ms))
        .run();
    };
    await addLead(`lm-${u}`, "meta_ads", metaLeadId, null, null, 1000);
    await addLead(`lg-${u}`, "landingpage", `lg-${u}`, `Cj0KCQ-test-gclid-${u}`, "gclid", 2000);

    const tick1 = await runConversionTick(e, new Date(t0 + 5000), fetchFn);
    expect(tick1.sent).toBeGreaterThanOrEqual(1);
    const metaCall = seen.filter((s) => s.url.includes("/998877665544/events")).pop()!;
    const metaForm = new URLSearchParams(String(metaCall.init!.body));
    // Lead-ID unverändert als Zahl (keine Rundung), CRM-Format
    expect(metaForm.get("data")).toContain(`"lead_id":${metaLeadId}`);
    expect(metaForm.get("data")).toContain(`"event_source":"crm"`);
    expect(metaForm.get("data")).not.toContain("example.test");

    // Projekt angelegt (Status gleich Auftrag) → Google: Projekt + Auftrag mit Wert, Meta: Auftrag (Projekt abgewählt)
    const dealId = `deal-${u}`;
    await env.DB.prepare(
      `INSERT INTO crm_deals (id, photovate_id, photovate_contact_id, contact_id, deal_number, status_id, amount, crm_created_at, created_at, updated_at) VALUES (?, ?, 'pc', ?, 'P-1', ?, 24500, ?, ?, ?)`,
    )
      .bind(dealId, `pv-${dealId}`, contactId, orderStatus, at(60_000), at(60_000), at(60_000))
      .run();
    await env.DB.prepare(`INSERT INTO events (id, type, contact_id, data, occurred_at, created_at) VALUES (?, 'crm.deal.created', ?, ?, ?, ?)`)
      .bind(`ev-${dealId}`, contactId, JSON.stringify({ dealId, status: orderStatus }), at(61_000), at(61_000))
      .run();
    await runConversionTick(e, new Date(t0 + 70_000), fetchFn);
    const ingest = seen.filter((s) => s.url.includes("events:ingest")).pop()!;
    const gBody = JSON.parse(String(ingest.init!.body)) as { destinations: { reference: string; productDestinationId: string; operatingAccount: { accountId: string } }[]; events: Record<string, unknown>[] };
    expect(gBody.destinations.map((d) => d.productDestinationId).sort()).toEqual(["776", "777"]);
    expect(gBody.destinations[0]!.operatingAccount.accountId).toBe("4444444444");
    const order = gBody.events.find((x) => (x.destinationReferences as string[])[0] === "order")!;
    expect(order).toMatchObject({ transactionId: `google_ads:order:${dealId}`, conversionValue: 24500, currency: "EUR", adIdentifiers: { gclid: `Cj0KCQ-test-gclid-${u}` } });
    expect(JSON.stringify(gBody)).not.toContain("example.test");
    const metaOrder = new URLSearchParams(String(seen.filter((s) => s.url.includes("/998877665544/events")).pop()!.init!.body)).get("data")!;
    expect(metaOrder).toContain('"event_name":"Auftrag"');
    expect(metaOrder).toContain('"value":24500');

    // Wiederholung erzeugt nichts doppelt
    await runConversionTick(e, new Date(t0 + 80_000), fetchFn);
    const rows = await env.DB.prepare(`SELECT platform, stage, status FROM ad_conversions WHERE lead_id IN (?, ?) ORDER BY platform, stage`).bind(`lm-${u}`, `lg-${u}`).all<{ platform: string; stage: string; status: string }>();
    expect(rows.results).toEqual([
      { platform: "google_ads", stage: "order", status: "sent" },
      { platform: "google_ads", stage: "project", status: "sent" },
      { platform: "meta", stage: "lead", status: "sent" },
      { platform: "meta", stage: "order", status: "sent" },
    ]);

    // Fehler → bleibt vorgemerkt mit Wartezeit; Protokoll zeigt den Fehler
    failGoogle = true;
    const deal2 = `deal2-${u}`;
    await env.DB.prepare(`INSERT INTO crm_deals (id, photovate_id, photovate_contact_id, contact_id, status_id, amount, crm_created_at, created_at, updated_at) VALUES (?, ?, 'pc', ?, 'neu', 0, ?, ?, ?)`)
      .bind(deal2, `pv-${deal2}`, contactId, at(90_000), at(90_000), at(90_000))
      .run();
    await env.DB.prepare(`INSERT INTO events (id, type, contact_id, data, occurred_at, created_at) VALUES (?, 'crm.deal.created', ?, ?, ?, ?)`)
      .bind(`ev-${deal2}`, contactId, JSON.stringify({ dealId: deal2, status: "neu" }), at(91_000), at(91_000))
      .run();
    await runConversionTick(e, new Date(t0 + 100_000), fetchFn);
    const pending = await env.DB.prepare(`SELECT status, attempts, last_error FROM ad_conversions WHERE deal_id = ?`).bind(deal2).first<{ status: string; attempts: number; last_error: string }>();
    expect(pending).toMatchObject({ status: "pending", attempts: 1 });
    expect(pending!.last_error).toContain("kaputt");
    const log = (await (await call("/ads/conversions")).json()) as { items: { stage: string; status: string }[]; settings: { meta: { datasetId: string } } };
    expect(log.settings.meta.datasetId).toBe("998877665544");
    expect(log.items.length).toBeGreaterThanOrEqual(5);

    await call("/ads/conversions/settings", "PUT", {});
  });

  it("baut Anfragen korrekt auf", () => {
    const row: ConversionRow = { id: "1", platform: "meta", stage: "order", dedupe_key: "meta:order:d1", identifier_type: "fbclid", identifier: "IwAR2F4-abc_def1234", event_time: "2026-12-13T10:00:00.000Z", value: 1000, currency: "EUR", attempts: 0, lead_received_at: "2026-12-01T08:00:00.000Z" };
    const data = JSON.parse(metaEventsJson([row])) as { user_data: { fbc: string }; event_time: number; action_source: string; custom_data: Record<string, unknown> }[];
    expect(data[0]!.user_data.fbc).toBe(`fb.1.${Date.parse("2026-12-01T08:00:00.000Z")}.IwAR2F4-abc_def1234`);
    expect(data[0]!.event_time).toBe(Date.parse("2026-12-13T10:00:00.000Z") / 1000);
    expect(data[0]!.action_source).toBe("system_generated");
    expect(data[0]!.custom_data).toEqual({ value: 1000, currency: "EUR" });
    const g = googleIngestBody({ external_id: "1234567890", login_customer_id: "9999999999" }, { order: "55" }, [{ ...row, platform: "google_ads", identifier_type: "wbraid", identifier: "wb-123" }]);
    expect(g.destinations[0]).toEqual({ reference: "order", operatingAccount: { accountType: "GOOGLE_ADS", accountId: "1234567890" }, loginAccount: { accountType: "GOOGLE_ADS", accountId: "9999999999" }, productDestinationId: "55" });
    expect(g.events[0]!.adIdentifiers).toEqual({ wbraid: "wb-123" });
  });
});
