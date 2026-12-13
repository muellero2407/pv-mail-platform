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
const app = () => createApp({ accessKeys: () => keys });
const call = async (path: string, method = "GET", body?: unknown) =>
  app().request(`/api/admin${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, env);

const now = "2026-12-13T10:00:00.000Z";
async function contact(o: { id: string; email: string; status: string; city: string; plz?: string; tags?: string[]; type?: string; pv?: string | null }) {
  await env.DB.prepare(
    `INSERT INTO contacts (id, photovate_id, email, status, city, postal_code, attributes, source, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'photovate', ?, ?)`,
  )
    .bind(o.id, o.pv ?? null, o.email, o.status, o.city, o.plz ?? null, JSON.stringify({ crm: { tags: o.tags ?? [], contactType: o.type ?? "customer" } }), now, now)
    .run();
}

describe("Zielgruppen", () => {
  it("wählt nur Abonnenten ohne Sperre und wendet die Regeln an", async () => {
    const city = `Segmentstadt-${crypto.randomUUID().slice(0, 8)}`;
    const p = (s: string) => `seg-${city}-${s}`.toLowerCase();
    await contact({ id: p("a"), email: `${p("a")}@example.test`, status: "subscribed", city, plz: "90402", tags: ["Kunde"], pv: p("pv-a") });
    await contact({ id: p("b"), email: `${p("b")}@example.test`, status: "subscribed", city, plz: "80331", tags: [], type: "representative" });
    await contact({ id: p("c"), email: `${p("c")}@example.test`, status: "unsubscribed", city, tags: ["Kunde"] });
    await contact({ id: p("d"), email: `${p("d")}@example.test`, status: "subscribed", city, tags: ["Kunde"] });
    await contact({ id: p("e"), email: `${p("e")}@example.test`, status: "none", city, tags: ["Kunde"] });
    await env.DB.prepare(`INSERT INTO suppressions (id, channel, address, reason, created_at) VALUES (?, 'email', ?, 'hard_bounce', ?)`)
      .bind(p("s"), `${p("d")}@example.test`, now)
      .run();
    await env.DB.prepare(
      `INSERT INTO crm_deals (id, photovate_id, photovate_contact_id, contact_id, status_id, project_type_id, created_at, updated_at) VALUES (?, ?, ?, ?, 'st-won', 'pt-pv', ?, ?)`,
    )
      .bind(p("deal"), p("pv-deal"), p("pv-a"), p("a"), now, now)
      .run();

    const preview = async (rules: unknown[], match = "all") => {
      const r = await call("/segments/preview", "POST", { definition: { match, rules: [{ field: "city", op: "any", values: [city.toUpperCase()] }, ...rules] } });
      expect(r.status).toBe(200);
      return (await r.json()) as { count: number; sample: { email: string }[]; allSubscribers: number };
    };
    const base = await preview([]);
    expect(base.count).toBe(2); // a, b – c abgemeldet, d gesperrt, e ohne Einwilligung
    expect(base.sample.map((s) => s.email).sort()).toEqual([`${p("a")}@example.test`, `${p("b")}@example.test`]);
    expect(base.allSubscribers).toBeGreaterThanOrEqual(2);

    expect((await preview([{ field: "crm_tag", op: "any", values: ["Kunde"] }])).count).toBe(1);
    expect((await preview([{ field: "crm_tag", op: "none", values: ["Kunde"] }])).count).toBe(1);
    expect((await preview([{ field: "deal_status", op: "any", values: ["st-won"] }])).sample[0]!.email).toBe(`${p("a")}@example.test`);
    expect((await preview([{ field: "project_type", op: "any", values: ["pt-pv"] }])).count).toBe(1);
    expect((await preview([{ field: "has_deal", op: "no", values: [] }])).sample[0]!.email).toBe(`${p("b")}@example.test`);
    expect((await preview([{ field: "postal_code", op: "any", values: ["90", "91"] }])).count).toBe(1);
    expect((await preview([{ field: "postal_code", op: "none", values: ["9"] }])).count).toBe(1);
    expect((await preview([{ field: "contact_type", op: "any", values: ["representative"] }])).count).toBe(1);
    expect((await preview([{ field: "in_crm", op: "yes", values: [] }])).count).toBe(1);
    // Unbekannte Felder werden verworfen, Werte nie ins SQL übernommen.
    expect((await preview([{ field: "status", op: "any", values: ["unsubscribed"] }, { field: "city", op: "none", values: ["x') OR 1=1 --"] }])).count).toBe(2);

    const tooMany = Array.from({ length: 40 }, (_, i) => String(10 + i));
    const complex = await call("/segments/preview", "POST", {
      definition: { match: "all", rules: [1, 2, 3].map(() => ({ field: "postal_code", op: "any", values: tooMany })) },
    });
    expect(complex.status).toBe(400);
  });

  it("verwaltet Zielgruppen und ordnet sie einem Newsletter zu", async () => {
    const city = `Zielort-${crypto.randomUUID().slice(0, 8)}`;
    await contact({ id: `z-${city}`, email: `z-${city}@example.test`.toLowerCase(), status: "subscribed", city });
    const created = await call("/segments", "POST", { name: "Nur Zielort", definition: { match: "all", rules: [{ field: "city", op: "any", values: [city] }] } });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    expect((await call("/segments", "POST", { name: " ", definition: {} })).status).toBe(400);

    const list = (await (await call("/segments")).json()) as { items: { id: string; count: number }[] };
    expect(list.items.find((i) => i.id === id)?.count).toBe(1);

    const camp = (await (await call("/campaigns", "POST", { name: "Mit Zielgruppe" })).json()) as { id: string };
    expect((await call(`/campaigns/${camp.id}`, "PUT", { segment_id: "gibt-es-nicht" })).status).toBe(400);
    expect((await call(`/campaigns/${camp.id}`, "PUT", { segment_id: id })).status).toBe(200);
    const rec = (await (await call(`/campaigns/${camp.id}/recipients`)).json()) as { count: number; segment: { name: string } };
    expect(rec).toMatchObject({ count: 1, segment: { name: "Nur Zielort" } });

    expect((await call(`/segments/${id}`, "PUT", { name: "Umbenannt", definition: { match: "all", rules: [] } })).status).toBe(200);
    expect(((await (await call(`/segments/${id}`)).json()) as { name: string }).name).toBe("Umbenannt");

    // Löschen: Entwurf fällt auf „alle Abonnenten“ zurück.
    expect((await call(`/segments/${id}`, "DELETE")).status).toBe(200);
    const after = (await (await call(`/campaigns/${camp.id}/recipients`)).json()) as { segment: null; count: number };
    expect(after.segment).toBeNull();
    expect(after.count).toBeGreaterThanOrEqual(1);
  });

  it("liefert Auswahllisten", async () => {
    await env.DB.prepare(
      `INSERT OR REPLACE INTO crm_lookups (system, kind, external_id, name, updated_at) VALUES ('photovate', 'tag', 't1', 'Kunde', ?), ('photovate', 'deal_status', 'st-won', 'Auftrag', ?)`,
    )
      .bind(now, now)
      .run();
    const r = (await (await call("/segments/options")).json()) as { crm_tag: { id: string }[]; deal_status: { id: string; name: string }[]; contact_type: unknown[] };
    expect(r.crm_tag).toContainEqual({ id: "Kunde", name: "Kunde" });
    expect(r.deal_status).toContainEqual({ id: "st-won", name: "Auftrag" });
    expect(r.contact_type.length).toBe(3);
  });
});
