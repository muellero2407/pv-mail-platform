import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { Env } from "../src/env.js";
import { RecordingMailProvider } from "./helpers.js";

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey as CryptoKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
});
async function auth(): Promise<Record<string, string>> {
  const t = await new SignJWT({ email: "vertrieb@example.test" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setSubject("user-1")
    .setIssuer("https://test-team.cloudflareaccess.com")
    .setAudience("test-aud")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
  return { "cf-access-jwt-assertion": t, "content-type": "application/json" };
}

const provider = new RecordingMailProvider();
const app = createApp({ accessKeys: () => keys, mailProvider: () => provider });
const testEnv = env as Env;
const api = async (path: string, method = "GET", body?: unknown) =>
  app.request(`/api/admin/offers${path}`, { method, headers: await auth(), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }, testEnv);

const ulid = () => `01J${crypto.randomUUID().replace(/-/g, "").toUpperCase().replace(/[ILOU]/g, "A").slice(0, 23)}`;
const now = new Date().toISOString();
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

const OFFER = `st-offer-${ulid()}`;
const WON = `st-won-${ulid()}`;
const TYPE = `pt-${ulid()}`;

async function contact(opts: { email?: string | null; phone?: string | null; status?: string; first?: string } = {}): Promise<string> {
  const id = ulid();
  await env.DB.prepare(
    `INSERT INTO contacts (id, email, phone, phone_type, first_name, last_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'Muster', ?, ?, ?)`,
  )
    .bind(id, opts.email === undefined ? `of-${id.toLowerCase()}@example.test` : opts.email, opts.phone ?? null, opts.phone ? "mobile" : null, opts.first ?? "Erika", opts.status ?? "none", now, now)
    .run();
  return id;
}
async function deal(contactId: string, opts: { status?: string; changed?: string | null; created?: string; nr?: string } = {}): Promise<string> {
  const id = ulid();
  await env.DB.prepare(
    `INSERT INTO crm_deals (id, photovate_id, photovate_contact_id, contact_id, deal_number, status_id, status_changed_at, project_type_id, amount, crm_created_at, created_at, updated_at)
     VALUES (?, ?, 'pc', ?, ?, ?, ?, ?, 19900, ?, ?, ?)`,
  )
    .bind(id, crypto.randomUUID(), contactId, opts.nr ?? "P-1", opts.status ?? OFFER, opts.changed === undefined ? daysAgo(3) : opts.changed, TYPE, opts.created ?? daysAgo(40), now, now)
    .run();
  return id;
}

beforeAll(async () => {
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO crm_lookups (system, kind, external_id, name, updated_at) VALUES ('photovate', 'deal_status', ?, 'Angebot verschickt an Kunde', ?)`).bind(OFFER, now),
    env.DB.prepare(`INSERT INTO crm_lookups (system, kind, external_id, name, updated_at) VALUES ('photovate', 'deal_status', ?, 'Won', ?)`).bind(WON, now),
    env.DB.prepare(`INSERT INTO crm_lookups (system, kind, external_id, name, updated_at) VALUES ('photovate', 'project_type', ?, 'Photovoltaik', ?)`).bind(TYPE, now),
  ]);
});

describe("Offene Angebote", () => {
  it("listet offene Projekte mit WhatsApp-Stand und Zeitraum, ohne Auftrags-Status", async () => {
    const a = await contact({ phone: "+4915112345671" });
    const b = await contact({ phone: "+4915112345672" });
    const dA = await deal(a, { nr: "P-A" });
    const dOld = await deal(b, { changed: null, created: daysAgo(60), nr: "P-OLD" });
    const dWon = await deal(b, { status: WON });
    // b hat schon per WhatsApp eingewilligt
    await env.DB.prepare(`INSERT INTO wa_threads (id, wa_phone, contact_id, consent_status, consent_at, created_at, updated_at) VALUES (?, ?, ?, 'granted', ?, ?, ?)`)
      .bind(ulid(), "+4915112345672", b, now, now, now)
      .run();

    const all = (await (await api("")).json()) as { statuses: { id: string }[]; offers: { dealId: string; wa: string; sinceApprox: boolean; projectType: string }[]; defaultStatusIds: string[] };
    expect(all.statuses.some((s) => s.id === OFFER)).toBe(true);
    expect(all.statuses.some((s) => s.id === WON)).toBe(false);
    expect(all.defaultStatusIds).toContain(OFFER);
    const mine = all.offers.filter((o) => [dA, dOld, dWon].includes(o.dealId));
    expect(mine.map((o) => o.dealId).sort()).toEqual([dA, dOld].sort());
    expect(mine.find((o) => o.dealId === dA)).toMatchObject({ wa: "none", sinceApprox: false, projectType: "Photovoltaik" });
    expect(mine.find((o) => o.dealId === dOld)).toMatchObject({ wa: "granted", sinceApprox: true });

    const recent = (await (await api("?days=14")).json()) as { offers: { dealId: string }[] };
    expect(recent.offers.some((o) => o.dealId === dA)).toBe(true);
    expect(recent.offers.some((o) => o.dealId === dOld)).toBe(false);
  });

  it("verschickt die Nachfass-Mail mit WhatsApp-Link, überspringt Eingewilligte, ohne E-Mail und Wiederholungen", async () => {
    const ok = await contact({ phone: "+4915112345681", first: "Clara" });
    const noMail = await contact({ email: null, phone: "+4915112345682" });
    const blocked = await contact({ status: "unsubscribed" });
    const dOk = await deal(ok, { nr: "P-777" });
    const dOk2 = await deal(ok, { nr: "P-778" });
    const dNoMail = await deal(noMail);
    const dBlocked = await deal(blocked);

    const text = (await (await api("")).json()) as { mail: { subject: string; body: string; link: string } };
    expect(text.mail.link).toMatch(/^https:\/\/wa\.me\/\d+\?text=/);

    expect((await api("/mail", "POST", { dealIds: [dOk], subject: text.mail.subject, body: "ohne Knopf", confirm: true })).status).toBe(400);
    expect((await api("/mail", "POST", { dealIds: [dOk], subject: text.mail.subject, body: text.mail.body })).status).toBe(400);

    const before = provider.sent.length;
    const res = await api("/mail", "POST", { dealIds: [dOk, dOk2, dNoMail, dBlocked], subject: text.mail.subject, body: text.mail.body, confirm: true });
    expect(res.status).toBe(200);
    const r = (await res.json()) as { sent: number; skipped: { dealId: string; reason: string }[] };
    expect(r.sent).toBe(1);
    expect(Object.fromEntries(r.skipped.map((s) => [s.dealId, s.reason]))).toEqual({ [dOk2]: "same_contact", [dNoMail]: "no_email", [dBlocked]: "email_blocked" });
    const mail = provider.sent.slice(before)[0]!;
    expect(mail.subject).toBe("Ihr Angebot P-777 – Fragen? Gern auch per WhatsApp");
    expect(mail.html).toContain("https://wa.me/");
    expect(mail.html).toContain("Photovoltaik");
    expect(mail.html).toContain("jederzeit mit „Stopp“ beenden");
    expect(mail.text).toContain("Per WhatsApp schreiben: https://wa.me/");
    expect(mail.html).not.toContain("{{");

    // Liste zeigt „angefragt“ und den letzten Schritt
    const list = (await (await api("")).json()) as { offers: { dealId: string; wa: string; lastAction: { kind: string } | null }[] };
    expect(list.offers.find((o) => o.dealId === dOk)).toMatchObject({ wa: "requested", lastAction: { kind: "mail" } });

    // Zweiter Versand binnen 14 Tagen → übersprungen
    const again = (await (await api("/mail", "POST", { dealIds: [dOk], subject: text.mail.subject, body: text.mail.body, confirm: true })).json()) as { sent: number; skipped: { reason: string }[] };
    expect(again.sent).toBe(0);
    expect(again.skipped[0]!.reason).toBe("recent_mail");

    // Testmail geht an die eigene Adresse, ohne Protokoll
    const t0 = provider.sent.length;
    const test = await api("/mail", "POST", { dealIds: [dNoMail], subject: text.mail.subject, body: text.mail.body, confirm: true, test: true });
    expect(test.status).toBe(200);
    expect(provider.sent[t0]!.to).toBe("vertrieb@example.test");
    expect(provider.sent[t0]!.subject.startsWith("[Test] ")).toBe(true);
  });

  it("legt Photovate-Aufgaben je Projekt an (einmal pro Tag)", async () => {
    const k = await contact({ phone: "+4915112345691" });
    const d = await deal(k, { nr: "P-900" });
    expect((await api("/tasks", "POST", { dealIds: [d], title: "Nachfassen" })).status).toBe(400);
    const r1 = (await (await api("/tasks", "POST", { dealIds: [d], title: "Angebot nachfassen", dueDays: 2, confirm: true })).json()) as { queued: number };
    expect(r1.queued).toBe(1);
    const r2 = (await (await api("/tasks", "POST", { dealIds: [d], title: "Angebot nachfassen", confirm: true })).json()) as { queued: number; existing: number };
    expect(r2).toEqual({ queued: 0, existing: 1 });
    const w = await env.DB.prepare(`SELECT kind, payload FROM crm_writes WHERE contact_id = ?`).bind(k).first<{ kind: string; payload: string }>();
    expect(w?.kind).toBe("task");
    const p = JSON.parse(w!.payload) as { title: string; description: string; dealId: string };
    expect(p.title).toBe("Angebot nachfassen");
    expect(p.description).toContain("Angebot P-900");
    expect(p.dealId).toMatch(/^[0-9a-f-]{36}$/);
  });
});
