import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey as CryptoKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
});

async function call(path: string) {
  const t = await new SignJWT({ email: "team@example.test" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setSubject("user-1")
    .setIssuer("https://test-team.cloudflareaccess.com")
    .setAudience("test-aud")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
  return createApp({ accessKeys: () => keys }).request(`/api/admin${path}`, { headers: { "cf-access-jwt-assertion": t } }, env);
}

describe("Übersicht und Kontakt-Details", () => {
  it("zählt Abonnenten, neue Einwilligungen und Leads; Kontakt-Details mit Verlauf", async () => {
    const now = new Date().toISOString();
    const old = "2020-01-01T00:00:00.000Z";
    const id = `ov-${crypto.randomUUID()}`;
    const mail = `${id}@example.test`;
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO contacts (id, email, first_name, status, created_at, updated_at) VALUES (?, ?, 'Olga', 'subscribed', ?, ?)`).bind(id, mail, now, now),
      env.DB.prepare(
        `INSERT INTO consents (id, contact_id, channel, purpose, action, method, source, occurred_at, details) VALUES (?, ?, 'email', 'newsletter', 'confirmed', 'doi_link', 'form', ?, '{"textVersion":"2026-12-10","ip":"1.2.3.4"}')`,
      ).bind(`${id}-c`, id, now),
      env.DB.prepare(`INSERT INTO leads (id, source, raw_payload, contact_id, is_test, received_at, updated_at) VALUES (?, 'landingpage', '{}', ?, 0, ?, ?)`).bind(`${id}-l1`, id, now, now),
      env.DB.prepare(`INSERT INTO leads (id, source, raw_payload, is_test, received_at, updated_at) VALUES (?, 'landingpage', '{}', 0, ?, ?)`).bind(`${id}-l2`, old, old),
    ]);

    const ov = (await (await call(`/overview?leadsSince=${encodeURIComponent(new Date(Date.now() - 60_000).toISOString())}`)).json()) as {
      contacts: { subscribed: number };
      last7Days: { newSubscribers: number; leads: number };
      newLeads: number | null;
      campaigns: { drafts: number; scheduled: unknown[]; recent: unknown[] };
    };
    expect(ov.contacts.subscribed).toBeGreaterThanOrEqual(1);
    expect(ov.last7Days.newSubscribers).toBeGreaterThanOrEqual(1);
    expect(ov.last7Days.leads).toBeGreaterThanOrEqual(1);
    expect(ov.newLeads).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(ov.campaigns.scheduled)).toBe(true);
    expect(((await (await call("/overview")).json()) as { newLeads: unknown }).newLeads).toBeNull();

    const filtered = (await (await call(`/crm/contacts?q=${encodeURIComponent(id)}&status=subscribed&scope=local`)).json()) as { items: { id: string }[] };
    expect(filtered.items.map((i) => i.id)).toEqual([id]);
    expect(((await (await call(`/crm/contacts?q=${encodeURIComponent(id)}&status=bounced`)).json()) as { total: number }).total).toBe(0);
    expect((await call(`/crm/contacts?status=quatsch`)).status).toBe(400);

    const detail = (await (await call(`/crm/contacts/${id}`)).json()) as {
      contact: Record<string, unknown>;
      consents: Record<string, unknown>[];
      leads: unknown[];
      suppression: unknown;
    };
    expect(detail.contact.email).toBe(mail);
    expect(detail.contact).not.toHaveProperty("attributes");
    expect(detail.consents[0]).toMatchObject({ action: "confirmed", textVersion: "2026-12-10" });
    expect(JSON.stringify(detail.consents)).not.toContain("1.2.3.4");
    expect(detail.leads).toHaveLength(1);
    expect(detail.suppression).toBeNull();
    expect((await call(`/crm/contacts/gibt-es-nicht`)).status).toBe(404);
  });
});
