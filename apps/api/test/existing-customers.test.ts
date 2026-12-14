import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { OBJECTION_NOTICE } from "@pv/shared";
import { createApp } from "../src/app.js";
import { processSendJob } from "../src/campaigns/sending.js";
import type { Env, SendJob } from "../src/env.js";
import { withObjectionNotice } from "../src/mail/send-service.js";
import { RecordingMailProvider } from "./helpers.js";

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

const HTML = `<html><body><p>Hallo {{vorname|du}}</p><p>Musterstraße 1</p><a href="{{unsubscribe_url}}" style="color:#fff">Vom Newsletter abmelden</a></body></html>`;
const TEXT = `Hallo\n\nMusterstraße 1\n\nVom Newsletter abmelden: {{unsubscribe_url}}`;

describe("Bestandskunden (§ 7 Abs. 3 UWG)", () => {
  it("setzt den Widerspruchshinweis vor den Abmeldelink", () => {
    const r = withObjectionNotice(HTML, TEXT);
    expect(r.html.indexOf("Sie erhalten diese E-Mail, weil Sie bei uns Kunde sind")).toBeLessThan(r.html.indexOf('<a href="{{unsubscribe_url}}"'));
    expect(r.html).toContain("pv-objection");
    const lines = r.text.split("\n");
    expect(lines.indexOf(OBJECTION_NOTICE)).toBe(lines.findIndex((l) => l.includes("{{unsubscribe_url}}")) - 2);
  });

  it("kennzeichnet nur passende Kunden und sendet ihnen nur bei eingeschaltetem Häkchen – mit Hinweis", async () => {
    const jobs: SendJob[] = [];
    const queue = { send: async (b: SendJob) => void jobs.push(b), sendBatch: async (m: { body: SendJob }[]) => void jobs.push(...m.map((x) => x.body)) };
    const testEnv = { ...env, SEND_QUEUE: queue as unknown as Queue<SendJob>, SEND_BATCH_SIZE: "10" } as Env;
    const app = createApp({ accessKeys: () => keys });
    const call = async (path: string, method = "GET", body?: unknown) =>
      app.request(`/api/admin${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, testEnv);

    const city = `Kundenort-${crypto.randomUUID().slice(0, 8)}`;
    const id = (s: string) => `ec-${city}-${s}`.toLowerCase();
    const now = new Date().toISOString();
    const people = [
      { k: "abo", type: "customer", status: "subscribed" },
      { k: "kunde", type: "customer", status: "none" },
      { k: "weg", type: "customer", status: "unsubscribed" },
      { k: "gesperrt", type: "customer", status: "none" },
      { k: "partner", type: "contact", status: "none" },
      { k: "lead", type: null, status: "none" },
    ];
    for (const p of people) {
      await env.DB.prepare(
        `INSERT INTO contacts (id, photovate_id, email, first_name, status, city, attributes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(id(p.k), p.type ? `pv-${id(p.k)}` : null, `${id(p.k)}@example.test`, p.k, p.status, city, JSON.stringify(p.type ? { crm: { contactType: p.type } } : {}), now, now)
        .run();
    }
    await env.DB.prepare(`INSERT INTO suppressions (id, channel, address, reason, created_at) VALUES (?, 'email', ?, 'manual', ?)`)
      .bind(`sup-${id("gesperrt")}`, `${id("gesperrt")}@example.test`, now)
      .run();

    expect((await call("/existing-customers/mark", "POST", { evidence: "Auftragsbestätigung", confirm: false })).status).toBe(400);
    expect((await call("/existing-customers/mark", "POST", { evidence: "kurz", confirm: true })).status).toBe(400);
    const marked = await call("/existing-customers/mark", "POST", { evidence: "Hinweis in der Auftragsbestätigung", confirm: true });
    expect(marked.status).toBe(200);
    const basis = await env.DB.prepare(`SELECT id, marketing_basis, status FROM contacts WHERE city = ? ORDER BY id`).bind(city).all<{ id: string; marketing_basis: string | null; status: string }>();
    const markedIds = basis.results.filter((r) => r.marketing_basis === "existing_customer").map((r) => r.id);
    expect(markedIds).toEqual([id("kunde")]);
    expect(basis.results.every((r) => r.status !== "subscribed" || r.id === id("abo"))).toBe(true); // Status unverändert

    const seg = (await (await call("/segments", "POST", { name: `Ort ${city}`, definition: { match: "all", rules: [{ field: "city", op: "any", values: [city] }] } })).json()) as { id: string };
    const camp = (await (await call("/campaigns", "POST", { name: "Kundentest" })).json()) as { id: string };
    expect((await call(`/campaigns/${camp.id}`, "PUT", { subject: "Neu", segment_id: seg.id, html: HTML, text: TEXT, design: {} })).status).toBe(200);

    expect(await (await call(`/campaigns/${camp.id}/recipients`)).json()).toMatchObject({ count: 1, includeCustomers: false });
    expect((await call(`/campaigns/${camp.id}/include-customers`, "PUT", { enabled: true })).status).toBe(200);
    expect(await (await call(`/campaigns/${camp.id}/recipients`)).json()).toMatchObject({ count: 2, subscribers: 1, customers: 1, includeCustomers: true });

    const start = await call(`/campaigns/${camp.id}/send`, "POST", {});
    expect(await start.json()).toMatchObject({ recipients: 2 });
    const provider = new RecordingMailProvider();
    for (const j of jobs.splice(0)) await processSendJob(testEnv, j, provider);
    const to = (k: string) => provider.sent.find((m) => m.to === `${id(k)}@example.test`);
    expect(provider.sent).toHaveLength(2);
    expect(to("kunde")!.html).toContain("weil Sie bei uns Kunde sind");
    expect(to("kunde")!.text).toContain(OBJECTION_NOTICE);
    expect(to("abo")!.html).not.toContain("weil Sie bei uns Kunde sind");

    // Nach Abmeldung: kein Bestandskunde mehr erreichbar, auch bei einem neuen Newsletter.
    await env.DB.prepare(`UPDATE contacts SET status = 'unsubscribed' WHERE id = ?`).bind(id("kunde")).run();
    const dup = (await (await call(`/campaigns/${camp.id}/duplicate`, "POST", {})).json()) as { id: string };
    expect(await (await call(`/campaigns/${dup.id}/recipients`)).json()).toMatchObject({ count: 1, customers: 0, includeCustomers: true });

    // Ohne Häkchen lässt der Versand Bestandskunden nicht durch (Schutz im SendService).
    await env.DB.prepare(`UPDATE contacts SET status = 'none' WHERE id = ?`).bind(id("kunde")).run();
    const only = (await (await call("/campaigns", "POST", { name: "Nur Abos" })).json()) as { id: string };
    await call(`/campaigns/${only.id}`, "PUT", { subject: "Nur Abos", segment_id: seg.id, html: HTML, text: TEXT, design: {} });
    await call(`/campaigns/${only.id}/send`, "POST", {});
    const p2 = new RecordingMailProvider();
    for (const j of jobs.splice(0)) await processSendJob(testEnv, j, p2);
    expect(p2.sent.map((m) => m.to)).toEqual([`${id("abo")}@example.test`]);

    // Entfernen
    const un = await call("/existing-customers/unmark", "POST", { confirm: true });
    expect(un.status).toBe(200);
    const left = await env.DB.prepare(`SELECT COUNT(*) AS n FROM contacts WHERE city = ? AND marketing_basis IS NOT NULL`).bind(city).first<{ n: number }>();
    expect(left?.n).toBe(0);
  });
});
