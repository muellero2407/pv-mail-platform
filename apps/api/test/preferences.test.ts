import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { cleanTopics } from "@pv/shared";
import { createApp } from "../src/app.js";
import { SendService } from "../src/mail/send-service.js";
import { recipientsWhere } from "../src/segments/query.js";
import { countRows, insertContact, RecordingMailProvider } from "./helpers.js";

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

const app = createApp();
const form = { "content-type": "application/x-www-form-urlencoded" };
const uid = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase();

async function sendTo(contactId: string, email: string, campaignId: string | null = null): Promise<{ messageId: string; path: string }> {
  const provider = new RecordingMailProvider();
  const out = await new SendService(env, provider).sendEmail({ to: email, contactId, kind: "campaign", campaignId: campaignId ?? undefined, subject: "News", html: "<p>x</p>", text: "x" });
  expect(out.status).toBe("sent");
  const url = provider.sent[0]!.headers!["List-Unsubscribe"]!.slice(1, -1);
  return { messageId: out.messageId, path: new URL(url).pathname };
}

describe("Themenliste", () => {
  it("vergibt IDs aus dem Namen, behält vorhandene und lehnt Dubletten ab", () => {
    const r = cleanTopics([{ id: "pv", name: "PV" }, { name: "Förderung & Strompreise" }, { name: "  " }, { id: "pv", name: "Noch eins" }]);
    expect("list" in r && r.list.map((t) => t.id)).toEqual(["pv", "foerderung-strompreise", "noch-eins"]);
    expect(cleanTopics([{ name: "A" }, { name: "a" }])).toEqual({ error: "duplicate" });
  });
});

describe("Einstellungsseite hinter dem Abmeldelink", () => {
  it("zeigt Themen und Häufigkeit, speichert ohne Abmeldung und protokolliert", async () => {
    const id = `01JPREF${uid()}`;
    const email = `pref-${id}@example.test`.toLowerCase();
    await insertContact(id, email, "subscribed");
    const { path } = await sendTo(id, email);

    const page = await (await app.request(path, {}, env)).text();
    expect(page).toContain("Ihre Newsletter-Einstellungen");
    expect(page).toContain("Wärmepumpe &amp; Heizen");
    expect(page).toContain("Jetzt abmelden");

    // Alle Themen außer PV abgewählt, quartalsweise
    const res = await app.request(`${path}/preferences`, { method: "POST", headers: form, body: "topic=pv-speicher&frequency=quarterly" }, env);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toContain("saved=1");
    const c = await env.DB.prepare(`SELECT status, newsletter_frequency, newsletter_paused_until FROM contacts WHERE id = ?`).bind(id).first();
    expect(c).toEqual({ status: "subscribed", newsletter_frequency: "quarterly", newsletter_paused_until: null });
    expect(await countRows("contact_topic_optouts", "contact_id = ?", id)).toBe(5);
    expect(await countRows("contact_topic_optouts", "contact_id = ? AND topic_id = 'pv-speicher'", id)).toBe(0);
    expect(await countRows("suppressions", "address = ?", email)).toBe(0);
    expect(await countRows("events", "type = 'contact.preferences_updated' AND contact_id = ?", id)).toBe(1);

    // Pause, danach wieder aufheben
    await app.request(`${path}/preferences`, { method: "POST", headers: form, body: "topic=pv-speicher&frequency=pause" }, env);
    const paused = await env.DB.prepare(`SELECT newsletter_paused_until AS p, newsletter_frequency AS f FROM contacts WHERE id = ?`).bind(id).first<{ p: string; f: string }>();
    expect(new Date(paused!.p).getTime()).toBeGreaterThan(Date.now() + 80 * 86_400_000);
    expect(paused!.f).toBe("quarterly");
    expect(await (await app.request(path, {}, env)).text()).toContain("Pausiert bis");
    await app.request(`${path}/preferences`, { method: "POST", headers: form, body: "topic=pv-speicher&frequency=all" }, env);
    expect(await env.DB.prepare(`SELECT newsletter_paused_until AS p FROM contacts WHERE id = ?`).bind(id).first()).toEqual({ p: null });
  });

  it("speichert den Abmeldegrund und zeigt danach nur noch „abgemeldet“", async () => {
    const id = `01JPRFU${uid()}`;
    const email = `unsub-${id}@example.test`.toLowerCase();
    await insertContact(id, email, "subscribed");
    const { path, messageId } = await sendTo(id, email);
    const res = await app.request(path, { method: "POST", headers: form, body: "confirm=1&reason=too_many" }, env);
    expect(await res.text()).toContain("Abmeldung erfolgreich");
    const ev = await env.DB.prepare(`SELECT data FROM events WHERE type = 'email.unsubscribed' AND message_id = ?`).bind(messageId).first<{ data: string }>();
    expect(JSON.parse(ev!.data)).toEqual({ method: "unsubscribe_page", reason: "too_many" });
    expect(await (await app.request(path, {}, env)).text()).toContain("Sie sind abgemeldet");
    // Einstellungen speichern geht danach nicht mehr
    await app.request(`${path}/preferences`, { method: "POST", headers: form, body: "frequency=monthly" }, env);
    expect(await env.DB.prepare(`SELECT newsletter_frequency AS f FROM contacts WHERE id = ?`).bind(id).first()).toEqual({ f: null });
  });

  it("ohne Einwilligung nur Abmelden, keine Einstellungen", async () => {
    const id = `01JPRFN${uid()}`;
    const email = `none-${id}@example.test`.toLowerCase();
    await insertContact(id, email, "subscribed");
    const { path } = await sendTo(id, email);
    await env.DB.prepare(`UPDATE contacts SET status = 'none' WHERE id = ?`).bind(id).run();
    const page = await (await app.request(path, {}, env)).text();
    expect(page).toContain("Newsletter abbestellen");
    expect(page).not.toContain("Einstellungen speichern");
  });
});

describe("Versand beachtet die Einstellungen", () => {
  it("Thema abgewählt, seltener und Pause schließen aus – Automations-Mails nicht betroffen", async () => {
    const tag = uid();
    const ids = { all: `01JPV${tag}A`, topic: `01JPV${tag}T`, quarterly: `01JPV${tag}Q`, quarterlyOld: `01JPV${tag}O`, paused: `01JPV${tag}P` };
    for (const [k, id] of Object.entries(ids)) await insertContact(id, `${k}-${id}@example.test`.toLowerCase(), "subscribed");
    const now = new Date();
    const iso = now.toISOString();
    await env.DB.prepare(`INSERT INTO contact_topic_optouts (contact_id, topic_id, created_at) VALUES (?, 'waermepumpe', ?)`).bind(ids.topic, iso).run();
    await env.DB.prepare(`UPDATE contacts SET newsletter_frequency = 'quarterly' WHERE id IN (?, ?)`).bind(ids.quarterly, ids.quarterlyOld).run();
    await env.DB.prepare(`UPDATE contacts SET newsletter_paused_until = ? WHERE id = ?`).bind(new Date(now.getTime() + 86_400_000).toISOString(), ids.paused).run();
    // Letzter Newsletter: vor 10 Tagen bzw. vor 100 Tagen
    const msg = async (contactId: string, daysAgo: number, campaignId: string | null = null) => {
      const t = new Date(now.getTime() - daysAgo * 86_400_000).toISOString();
      await env.DB.prepare(
        `INSERT INTO messages (id, channel, kind, contact_id, campaign_id, address, status, created_at, updated_at) VALUES (?, 'email', 'campaign', ?, ?, 'x@example.test', 'sent', ?, ?)`,
      )
        .bind(`m-${crypto.randomUUID()}`, contactId, campaignId, t, t)
        .run();
    };
    await msg(ids.quarterly, 10);
    await msg(ids.quarterlyOld, 100);

    const pick = async (opts: Parameters<typeof recipientsWhere>[2]) => {
      const w = await recipientsWhere(env.DB, null, opts);
      const list = Object.values(ids);
      const rows = await env.DB.prepare(`SELECT id FROM contacts c WHERE ${w.sql} AND c.id IN (${list.map(() => "?").join(",")}) ORDER BY id`)
        .bind(...w.params, ...list)
        .all<{ id: string }>();
      return rows.results.map((r) => r.id);
    };
    const sorted = (xs: string[]) => [...xs].sort();
    expect(await pick({ newsletter: { campaignId: "camp-x", topicId: "waermepumpe" } })).toEqual(sorted([ids.all, ids.quarterlyOld]));
    expect(await pick({ newsletter: { campaignId: "camp-x", topicId: null } })).toEqual(sorted([ids.all, ids.topic, ids.quarterlyOld]));
    // Ohne Newsletter-Optionen (z. B. Zielgruppen-Zählung) unverändert alle
    expect(await pick({})).toEqual(sorted(Object.values(ids)));
  });

  it("Admin: Themenliste speichern, Thema am Newsletter, Ausschluss in der Empfängerzahl", async () => {
    const a = createApp({ accessKeys: () => keys });
    const call = async (path: string, method = "GET", body?: unknown) =>
      a.request(`/api/admin${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, env);

    const list = (await (await call("/newsletter-topics")).json()) as { items: { id: string; name: string }[]; stats: unknown };
    expect(list.items.length).toBe(6);
    expect(list.stats).toBeTruthy();
    const saved = await call("/newsletter-topics", "PUT", { items: [...list.items, { name: "Balkonkraftwerk", description: "" }] });
    expect(((await saved.json()) as { items: { id: string }[] }).items.at(-1)!.id).toBe("balkonkraftwerk");

    const created = (await (await call("/campaigns", "POST", { name: "Thema-Test" })).json()) as { id: string };
    expect((await call(`/campaigns/${created.id}/topic`, "PUT", { topicId: "gibt-es-nicht" })).status).toBe(400);
    expect((await call(`/campaigns/${created.id}/topic`, "PUT", { topicId: "balkonkraftwerk" })).status).toBe(200);

    const id = `01JPRFA${uid()}`;
    await insertContact(id, `adm-${id}@example.test`.toLowerCase(), "subscribed");
    const before = (await (await call(`/campaigns/${created.id}/recipients`)).json()) as { count: number; excludedByPreferences: number };
    expect((await call(`/newsletter-topics/contacts/${id}`, "PUT", { topicsOff: ["balkonkraftwerk", "unbekannt"], frequency: "all" })).status).toBe(200);
    const after = (await (await call(`/campaigns/${created.id}/recipients`)).json()) as { count: number; excludedByPreferences: number };
    expect(after.count).toBe(before.count - 1);
    expect(after.excludedByPreferences).toBe(before.excludedByPreferences + 1);
    const prefs = (await (await call(`/newsletter-topics/contacts/${id}`)).json()) as { preferences: { topicsOff: string[] } };
    expect(prefs.preferences.topicsOff).toEqual(["balkonkraftwerk"]);

    // Thema entfernen → Abwahlen weg, Entwurf wird allgemein
    await call("/newsletter-topics", "PUT", { items: list.items });
    expect(await countRows("contact_topic_optouts", "topic_id = 'balkonkraftwerk'")).toBe(0);
    expect(await env.DB.prepare(`SELECT topic_id FROM campaigns WHERE id = ?`).bind(created.id).first()).toEqual({ topic_id: null });
  });
});
