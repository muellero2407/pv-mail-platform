import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, exportPKCS8, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { berlinMidnightUtc, leadPlatform } from "../src/ads/report.js";
import { addDays, berlinDate, runAdsTick } from "../src/ads/sync.js";
import type { Env } from "../src/env.js";

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;
let saJson: string;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey as CryptoKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
  const sa = await generateKeyPair("RS256", { extractable: true });
  saJson = JSON.stringify({ type: "service_account", client_email: "mc@projekt.iam.gserviceaccount.com", private_key: await exportPKCS8(sa.privateKey), private_key_id: "kid1", token_uri: "https://oauth2.googleapis.com/token" });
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

const today = berlinDate(new Date());
const yesterday = addDays(today, -1);

interface Seen {
  url: string;
  init?: RequestInit;
}
function fakeAds(seen: Seen[]) {
  return async (url: string, init?: RequestInit): Promise<Response> => {
    seen.push({ url, init });
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
    if (url.startsWith("https://oauth2.googleapis.com/token")) return json({ access_token: "g-token", expires_in: 3600 });
    if (url.includes("googleAds:search")) {
      const q = (JSON.parse(String(init?.body)) as { query: string }).query;
      if (q.includes("FROM customer")) return json({ results: [{ customer: { descriptiveName: "Müller Google", currencyCode: "EUR", timeZone: "Europe/Berlin" } }] });
      return json({
        results: [
          { campaign: { id: "111", name: "PV Suche", status: "ENABLED" }, segments: { date: yesterday }, metrics: { impressions: "1000", clicks: "50", costMicros: "25500000", conversions: 3 } },
          { campaign: { id: "111", name: "PV Suche", status: "ENABLED" }, segments: { date: today }, metrics: { impressions: "200", clicks: "10", costMicros: "4500000" } },
        ],
      });
    }
    if (url.includes("/act_123456789/insights")) {
      expect(new URL(url).searchParams.get("time_increment")).toBe("1");
      return json({
        data: [{ campaign_id: "m-777", campaign_name: "Wärmepumpe Leads", spend: "40.25", impressions: "5000", clicks: "80", reach: "3000", actions: [{ action_type: "link_click", value: "70" }, { action_type: "lead", value: "4" }], date_start: yesterday, date_stop: yesterday }],
        paging: { cursors: { before: "a", after: "b" } },
      });
    }
    if (url.includes("/act_123456789?")) return json({ name: "Müller Meta", currency: "EUR", timezone_name: "Europe/Berlin", account_status: 1 });
    return json({ error: { message: "unbekannt" } }, 404);
  };
}

function setup(seen: Seen[], configured = true) {
  const app = createApp({ accessKeys: () => keys, adsFetch: fakeAds(seen) });
  const e = configured ? ({ ...env, META_ADS_ACCESS_TOKEN: "m-token", GOOGLE_ADS_SERVICE_ACCOUNT: saJson } as Env) : (env as Env);
  const call = async (path: string, method = "GET", body?: unknown) =>
    app.request(`/api/admin${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, e);
  return { call, e };
}

describe("Werbe-Cockpit", () => {
  it("verbindet Konten, ruft Kennzahlen ab und verknüpft sie mit Anfragen und Aufträgen", async () => {
    const seen: Seen[] = [];
    const bare = setup(seen, false);
    expect((await bare.call("/ads/accounts", "POST", { platform: "meta", externalId: "act_123456789" })).status).toBe(503);

    const { call } = setup(seen);
    expect((await call("/ads/accounts", "POST", { platform: "google_ads", externalId: "12-34" })).status).toBe(400);
    const g = await call("/ads/accounts", "POST", { platform: "google_ads", externalId: "123-456-7890", loginCustomerId: "111-222-3333" });
    expect(g.status).toBe(200);
    const m = await call("/ads/accounts", "POST", { platform: "meta", externalId: "act_123456789" });
    expect(m.status).toBe(200);
    expect((await call("/ads/accounts", "POST", { platform: "meta", externalId: "123456789" })).status).toBe(409);
    const list = (await (await call("/ads/accounts")).json()) as { items: { id: string; platform: string; name: string }[]; configured: Record<string, boolean> };
    expect(list.configured).toEqual({ google_ads: true, meta: true });
    expect(list.items.map((i) => i.name).sort()).toEqual(["Müller Google", "Müller Meta"]);

    for (const a of list.items) expect((await call(`/ads/accounts/${a.id}/sync`, "POST", {})).status).toBe(200);
    // Google: Dienstkonto-Anmeldung per JWT, Bearer-Token und Verwaltungskonto im Header; Token nie im Fehlertext.
    const tokenReq = seen.find((s) => s.url.startsWith("https://oauth2.googleapis.com/token"))!;
    const form = new URLSearchParams(String(tokenReq.init?.body));
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    expect(form.get("assertion")?.split(".")).toHaveLength(3);
    const search = seen.find((s) => s.url.includes("/customers/1234567890/googleAds:search"))!;
    const h = search.init?.headers as Record<string, string>;
    expect(h.authorization).toBe("Bearer g-token");
    expect(h["login-customer-id"]).toBe("1112223333");

    // Anfragen: Meta-Lead-Formular, Website mit gclid + utm_campaign = Kampagnenname, Website ohne Werbung
    const now = new Date().toISOString();
    const u = crypto.randomUUID().slice(0, 8);
    const contactId = `ads-${u}`;
    await env.DB.prepare(`INSERT INTO contacts (id, email, status, created_at, updated_at) VALUES (?, ?, 'none', ?, ?)`).bind(contactId, `${contactId}@example.test`, now, now).run();
    const lead = (id: string, source: string, campaign: string | null, clickType: string | null, utm: object, contact: string | null) =>
      env.DB.prepare(
        `INSERT INTO leads (id, source, external_lead_id, campaign_id, click_id_type, utm, raw_payload, contact_id, status, received_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '{}', ?, 'processed', ?, ?)`,
      )
        .bind(id, source, id, campaign, clickType, JSON.stringify(utm), contact, now, now)
        .run();
    await lead(`l1-${u}`, "meta_ads", "m-777", null, {}, contactId);
    await lead(`l2-${u}`, "landingpage", "pv suche", "gclid", { utm_campaign: "pv suche" }, null);
    await lead(`l3-${u}`, "landingpage", null, null, {}, null);
    const status = `auftrag-${u}`;
    await env.DB.prepare(`INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('attribution', ?, ?, 'test') ON CONFLICT (key) DO UPDATE SET value = excluded.value`)
      .bind(JSON.stringify({ orderStatusIds: [status], leadDays: 30, dealDays: 90 }), now)
      .run();
    await env.DB.prepare(
      `INSERT INTO crm_deals (id, photovate_id, photovate_contact_id, contact_id, status_id, amount, crm_created_at, created_at, updated_at) VALUES (?, ?, 'pc', ?, ?, 18500, ?, ?, ?)`,
    )
      .bind(`d-${u}`, `pv-d-${u}`, contactId, status, new Date(Date.now() + 60_000).toISOString(), now, now)
      .run();

    const r = (await (await call(`/ads/report?from=${addDays(today, -6)}&to=${today}`)).json()) as {
      totals: { cost: number; clicks: number; leads: number; orders: number; revenue: number };
      campaigns: { platform: string; campaignId: string; name: string; cost: number; leads: number; orders: number; status: string | null; platformConversions: number }[];
      daily: { date: string; cost: number }[];
      organicLeads: number;
      orderStatusConfigured: boolean;
    };
    const google = r.campaigns.find((c) => c.campaignId === "111")!;
    expect(google.cost).toBeCloseTo(30);
    expect(google.status).toBe("aktiv");
    expect(google.leads).toBe(1);
    const meta = r.campaigns.find((c) => c.campaignId === "m-777")!;
    expect(meta.cost).toBeCloseTo(40.25);
    expect(meta.platformConversions).toBe(4);
    expect(meta.leads).toBe(1);
    expect(meta.orders).toBe(1);
    expect(r.totals.revenue).toBe(18500);
    expect(r.organicLeads).toBeGreaterThanOrEqual(1);
    expect(r.orderStatusConfigured).toBe(true);
    expect(r.daily).toHaveLength(7);
    expect(r.daily.find((d) => d.date === yesterday)!.cost).toBeCloseTo(65.75);

    // Erneuter Abruf ersetzt statt zu verdoppeln
    await call(`/ads/accounts/${list.items[0]!.id}/sync`, "POST", {});
    const again = (await (await call(`/ads/report?from=${addDays(today, -6)}&to=${today}`)).json()) as { totals: { cost: number } };
    expect(again.totals.cost).toBeCloseTo(r.totals.cost);

    // Takt: nichts vor 6 Uhr, danach nichts, solange der letzte Abruf frisch ist
    const { e } = setup(seen);
    expect((await runAdsTick(e, new Date(`${today}T02:00:00Z`), fakeAds(seen))).synced).toBeNull();
    const later = new Date(Date.now() + 21 * 3_600_000);
    const tick = await runAdsTick(e, later, fakeAds(seen));
    if (Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", hourCycle: "h23" }).format(later)) >= 6) expect(tick.synced).not.toBeNull();

    for (const a of list.items) expect((await call(`/ads/accounts/${a.id}`, "DELETE")).status).toBe(200);
  });

  it("ordnet Anfragen Plattformen zu und rechnet deutsche Mitternacht", () => {
    expect(leadPlatform({ source: "landingpage", click_id_type: "fbclid", utm: "{}" })).toBe("meta");
    expect(leadPlatform({ source: "landingpage", click_id_type: null, utm: JSON.stringify({ utm_source: "google", utm_medium: "cpc" }) })).toBe("google_ads");
    expect(leadPlatform({ source: "landingpage", click_id_type: null, utm: JSON.stringify({ utm_source: "newsletter", utm_medium: "email" }) })).toBeNull();
    expect(berlinMidnightUtc("2026-12-13")).toBe("2026-12-12T23:00:00.000Z");
    expect(berlinMidnightUtc("2026-07-01")).toBe("2026-06-30T22:00:00.000Z");
  });
});
