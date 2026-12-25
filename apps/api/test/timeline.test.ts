import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadTimeline } from "../src/contacts/timeline.js";
import type { Env } from "../src/env.js";
import { insertContact } from "./helpers.js";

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
  return { "cf-access-jwt-assertion": t };
}
const app = createApp({ accessKeys: () => keys });
const uid = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase();
const at = (min: number) => new Date(Date.UTC(2026, 11, 1, 9, 0) + min * 60_000).toISOString();

async function event(type: string, contactId: string, data: unknown, occurredAt: string, extra: { campaignId?: string; messageId?: string } = {}) {
  await env.DB.prepare(
    `INSERT INTO events (id, type, channel, contact_id, message_id, campaign_id, data, occurred_at, created_at) VALUES (?, ?, 'email', ?, ?, ?, ?, ?, ?)`,
  )
    .bind(`ev-${uid()}`, type, contactId, extra.messageId ?? null, extra.campaignId ?? null, JSON.stringify(data), occurredAt, occurredAt)
    .run();
}

describe("Verlauf im Kontaktfenster", () => {
  it("führt Anfrage, E-Mails, Klicks, Website, Projekt und Einwilligung zusammen", async () => {
    const id = `tl-${uid()}`;
    await insertContact(id, `${id.toLowerCase()}@example.test`, "subscribed");
    const db = env.DB;
    await db.prepare(`UPDATE contacts SET created_at = ? WHERE id = ?`).bind(at(0), id).run();
    const camp = `c-${uid()}`;
    const msg = `m-${uid()}`;
    const deal = `d-${uid()}`;
    const status1 = `s1-${uid()}`;
    const status2 = `s2-${uid()}`;
    const pt = `pt-${uid()}`;
    await db.batch([
      db.prepare(`INSERT INTO campaigns (id, channel, name, subject, status, created_at, updated_at) VALUES (?, 'email', 'Dezember-Newsletter', 'Wärme im Winter', 'sent', ?, ?)`).bind(camp, at(0), at(0)),
      db.prepare(`INSERT INTO campaign_links (campaign_id, idx, url, label, interest, created_at) VALUES (?, 0, 'https://www.example.test/waermepumpe', 'Mehr zur Wärmepumpe', 'Wärmepumpe', ?)`).bind(camp, at(0)),
      db
        .prepare(`INSERT INTO messages (id, channel, kind, contact_id, campaign_id, address, subject, status, created_at, updated_at) VALUES (?, 'email', 'campaign', ?, ?, 'x@example.test', 'Wärme im Winter', 'delivered', ?, ?)`)
        .bind(msg, id, camp, at(10), at(10)),
      db
        .prepare(
          `INSERT INTO leads (id, source, external_lead_id, raw_payload, contact_id, status, form_name, received_at, updated_at) VALUES (?, 'landingpage', ?, '{}', ?, 'processed', 'Kontaktformular', ?, ?)`,
        )
        .bind(`l-${uid()}`, uid(), id, at(1), at(1)),
      db
        .prepare(`INSERT INTO consents (id, contact_id, channel, purpose, action, method, source, occurred_at) VALUES (?, ?, 'email', 'newsletter', 'confirmed', 'doi_link', 'form', ?)`)
        .bind(`co-${uid()}`, id, at(2)),
      db.prepare(`INSERT INTO crm_lookups (system, kind, external_id, name, updated_at) VALUES ('photovate', 'deal_status', ?, 'Angebot', ?)`).bind(status1, at(0)),
      db.prepare(`INSERT INTO crm_lookups (system, kind, external_id, name, updated_at) VALUES ('photovate', 'deal_status', ?, 'Auftrag', ?)`).bind(status2, at(0)),
      db.prepare(`INSERT INTO crm_lookups (system, kind, external_id, name, updated_at) VALUES ('photovate', 'project_type', ?, 'Wärmepumpe', ?)`).bind(pt, at(0)),
      db
        .prepare(
          `INSERT INTO crm_deals (id, photovate_id, photovate_contact_id, contact_id, deal_number, status_id, project_type_id, amount, crm_created_at, created_at, updated_at) VALUES (?, ?, 'pc', ?, 'P-77', ?, ?, 24500, ?, ?, ?)`,
        )
        .bind(deal, `pv-${deal}`, id, status2, pt, at(100), at(100), at(100)),
      db.prepare(`INSERT INTO web_visits (id, contact_id, host, path, title, session_start, created_at) VALUES (?, ?, 'www.example.test', '/', 'Start', 1, ?)`).bind(`w-${uid()}`, id, at(30)),
      db.prepare(`INSERT INTO web_visits (id, contact_id, host, path, title, session_start, created_at) VALUES (?, ?, 'www.example.test', '/waermepumpe', 'Wärmepumpe', 0, ?)`).bind(`w-${uid()}`, id, at(31)),
      db.prepare(`INSERT INTO web_visits (id, contact_id, host, path, title, session_start, created_at) VALUES (?, ?, 'www.example.test', '/kontakt', NULL, 1, ?)`).bind(`w-${uid()}`, id, at(90)),
    ]);
    await event("email.open", id, { auto: false }, at(15), { campaignId: camp, messageId: msg });
    await event("email.open", id, { auto: true }, at(11), { campaignId: camp, messageId: msg }); // Apple-Vorabladung: nicht anzeigen
    await event("email.click", id, { link: 0, auto: false }, at(16), { campaignId: camp, messageId: msg });
    await event("email.click", id, { link: 0, auto: true }, at(10.1), { campaignId: camp, messageId: msg }); // Scanner: nicht anzeigen
    await event("contact.interest", id, { interest: "Wärmepumpe", link: 0 }, at(15.5), { campaignId: camp, messageId: msg });
    await event("web.visit", id, { host: "www.example.test", path: "/" }, at(30));
    await event("web.visit", id, { host: "www.example.test", path: "/kontakt" }, at(90));
    await event("crm.deal.status_changed", id, { dealId: deal, from: status1, to: status2 }, at(200));

    const res = await app.request(`/api/admin/crm/contacts/${id}/timeline`, { headers: await auth() }, env as Env);
    expect(res.status).toBe(200);
    const page = (await res.json()) as { items: { at: string; kind: string; title: string; detail?: string; highlight?: boolean }[]; nextBefore: string | null };
    const kinds = page.items.map((i) => i.kind);
    expect(kinds).toEqual([
      "crm.deal.status",
      "crm.deal.created",
      "web.visit",
      "web.visit",
      "email.click",
      "contact.interest",
      "email.open",
      "email.sent",
      "consent.confirmed",
      "lead",
      "contact.created",
    ]);
    const byKind = (k: string) => page.items.filter((i) => i.kind === k);
    expect(byKind("crm.deal.status")[0]!.title).toBe("Projektstatus: Angebot → Auftrag");
    expect(byKind("crm.deal.status")[0]!.detail).toContain("P-77");
    expect(byKind("crm.deal.created")[0]!.title).toBe("Projekt angelegt: Wärmepumpe");
    expect(byKind("email.click")[0]!.detail).toBe("Mehr zur Wärmepumpe → example.test/waermepumpe");
    expect(byKind("contact.interest")[0]!.title).toBe("Interesse gezeigt: Wärmepumpe");
    const visits = byKind("web.visit");
    expect(visits[1]!.detail).toBe("2 Seiten: Start, Wärmepumpe");
    expect(visits[0]!.detail).toBe("1 Seite: /kontakt");
    expect(byKind("lead")[0]!.title).toBe("Anfrage über Website-Formular");
    expect(page.nextBefore).toBeNull();

    // Blättern: 3 je Seite, ohne Doppelte und ohne Lücken
    const seen: string[] = [];
    let before: string | null = null;
    for (let i = 0; i < 10; i++) {
      const p = await loadTimeline(env.DB, id, { before, limit: 3 });
      seen.push(...p!.items.map((x) => `${x.at}|${x.kind}`));
      before = p!.nextBefore;
      if (!before) break;
    }
    expect(seen.length).toBe(page.items.length);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("zeigt Abmeldung einmal mit Grund und unbekannte Kontakte als 404", async () => {
    const id = `tl-${uid()}`;
    await insertContact(id, `${id.toLowerCase()}@example.test`, "unsubscribed");
    await env.DB.prepare(`INSERT INTO consents (id, contact_id, channel, purpose, action, method, occurred_at) VALUES (?, ?, 'email', 'newsletter', 'revoked', 'unsubscribe_page', ?)`)
      .bind(`co-${uid()}`, id, at(5))
      .run();
    await event("email.unsubscribed", id, { method: "unsubscribe_page", reason: "too_many" }, at(5));
    const page = await loadTimeline(env.DB, id);
    const unsub = page!.items.filter((i) => i.group === "consent");
    expect(unsub).toHaveLength(1);
    expect(unsub[0]!.detail).toBe("Grund: zu viele E-Mails");

    const res = await app.request(`/api/admin/crm/contacts/gibt-es-nicht/timeline`, { headers: await auth() }, env as Env);
    expect(res.status).toBe(404);
  });
});
