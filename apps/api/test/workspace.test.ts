import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { Env } from "../src/env.js";
import { newId } from "../src/lib/ids.js";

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
const e = env as unknown as Env;

describe("Arbeitsplatz: Heute zu tun, Einrichtung, Schnellsuche", () => {
  it("zählt offene Aufgaben", async () => {
    const app = createApp({ accessKeys: () => keys });
    const h = await auth();
    const now = new Date().toISOString();
    const since = new Date(Date.now() - 60_000).toISOString();
    const leadId = newId();
    await e.DB.batch([
      e.DB.prepare(
        `INSERT INTO leads (id, source, external_lead_id, raw_payload, status, is_test, received_at, updated_at)
         VALUES (?, 'landingpage', ?, '{}', 'received', 0, ?, ?)`,
      ).bind(leadId, `ws-${leadId}`, now, now),
      e.DB.prepare(
        `INSERT INTO wa_threads (id, wa_user_id, unread, status, created_at, updated_at) VALUES (?, ?, 2, 'open', ?, ?)`,
      ).bind(newId(), `ws-${leadId}`, now, now),
    ]);
    const r = await app.request(`/api/admin/workspace/todos?leadsSince=${encodeURIComponent(since)}`, { headers: h }, e);
    expect(r.status).toBe(200);
    const t = (await r.json()) as { newLeads: { count: number }; whatsappUnread: number; running: unknown[]; scheduled: unknown[] };
    expect(t.newLeads.count).toBeGreaterThanOrEqual(1);
    expect(t.whatsappUnread).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(t.running)).toBe(true);

    const st = await app.request(`/api/admin/workspace/start?leadsSince=${encodeURIComponent(since)}`, { headers: h }, e);
    expect(st.status).toBe(200);
    const s = (await st.json()) as { leads: { id: string; isNew: boolean }[]; leadsNew: number; whatsapp: { open: number; unread: number; threads: unknown[] } };
    expect(s.leads.find((l) => l.id === leadId)?.isNew).toBe(true);
    expect(s.leadsNew).toBeGreaterThanOrEqual(1);
    expect(s.whatsapp.unread).toBeGreaterThanOrEqual(1);
  });

  it("zeigt die Einrichtung und merkt sich von Hand erledigte Schritte", async () => {
    const app = createApp({ accessKeys: () => keys });
    const h = await auth();
    const r = await app.request("/api/admin/workspace/setup", { headers: h }, e);
    expect(r.status).toBe(200);
    const s = (await r.json()) as { items: { id: string; state: string; manual?: boolean }[] };
    expect(s.items.find((i) => i.id === "mail")).toBeTruthy();
    expect(s.items.find((i) => i.id === "ad_click")?.state).toBe("manual");

    const bad = await app.request("/api/admin/workspace/setup/mail", { method: "PUT", headers: h, body: JSON.stringify({ done: true }) }, e);
    expect(bad.status).toBe(400);
    const ok = await app.request("/api/admin/workspace/setup/ad_click", { method: "PUT", headers: h, body: JSON.stringify({ done: true }) }, e);
    const after = (await ok.json()) as { items: { id: string; state: string }[] };
    expect(after.items.find((i) => i.id === "ad_click")?.state).toBe("ok");
    const undo = await app.request("/api/admin/workspace/setup/ad_click", { method: "PUT", headers: h, body: JSON.stringify({ done: false }) }, e);
    expect(((await undo.json()) as { items: { id: string; state: string }[] }).items.find((i) => i.id === "ad_click")?.state).toBe("manual");
  });

  it("findet Kontakte, Newsletter und Automationen", async () => {
    const app = createApp({ accessKeys: () => keys });
    const h = await auth();
    const now = new Date().toISOString();
    const id = newId();
    await e.DB.batch([
      e.DB.prepare(`INSERT INTO contacts (id, email, first_name, last_name, status, created_at, updated_at) VALUES (?, ?, 'Wilma', 'Suchtestfrau', 'none', ?, ?)`).bind(
        id,
        `ws-${id.toLowerCase()}@example.test`,
        now,
        now,
      ),
      e.DB.prepare(`INSERT INTO automations (id, name, trigger_type, status, created_at, updated_at) VALUES (?, 'Suchtest-Ablauf', 'lead.received', 'draft', ?, ?)`).bind(newId(), now, now),
    ]);
    const r = (await (await app.request("/api/admin/workspace/search?q=suchtest", { headers: h }, e)).json()) as {
      contacts: { id: string }[];
      automations: { name: string }[];
    };
    expect(r.contacts.map((x) => x.id)).toContain(id);
    expect(r.automations.map((x) => x.name)).toContain("Suchtest-Ablauf");
    const short = (await (await app.request("/api/admin/workspace/search?q=s", { headers: h }, e)).json()) as { contacts: unknown[] };
    expect(short.contacts).toHaveLength(0);
  });
});
