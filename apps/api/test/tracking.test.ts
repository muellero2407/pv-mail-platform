import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { processSendJob } from "../src/campaigns/sending.js";
import type { Env, SendJob } from "../src/env.js";
import { extractLinks, isAutomaticClick, isAutomaticOpen, prepareTrackedHtml } from "../src/tracking/links.js";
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

const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

describe("Link-Logik", () => {
  it("erfasst Links in Reihenfolge, lässt Abmeldelink und mailto unverändert, hängt das Pixel an", () => {
    const html = `<html><body><a href="https://a.example/x?p=1&amp;q=2"><b>Mehr</b> lesen</a>
      <a href="{{unsubscribe_url}}">Abmelden</a><a href="mailto:info@example.test">Mail</a>
      <a class="b" href='https://b.example/'><img src="https://img/x.png" alt="Wärmepumpe"></a></body></html>`;
    expect(extractLinks(html)).toEqual([
      { idx: 0, url: "https://a.example/x?p=1&q=2", label: "Mehr lesen" },
      { idx: 1, url: "https://b.example/", label: "Wärmepumpe" },
    ]);
    const out = prepareTrackedHtml(html, "https://go.example.test/", new Map([["https://a.example/x?p=1&q=2", 0], ["https://b.example/", 1]]));
    expect(out).toContain(`href="https://go.example.test/t/c/__PV_TRACK_TOKEN__/0"`);
    expect(out).toContain(`href='https://go.example.test/t/c/__PV_TRACK_TOKEN__/1'`);
    expect(out).toContain(`href="{{unsubscribe_url}}"`);
    expect(out).toContain(`href="mailto:info@example.test"`);
    expect(out).toMatch(/<img src="https:\/\/go\.example\.test\/t\/o\/__PV_TRACK_TOKEN__"[^>]*\/><\/body>/);
  });

  it("erkennt automatische Abrufe", () => {
    expect(isAutomaticOpen({ userAgent: "Mozilla/5.0", asOrganization: "", method: "GET" })).toBe(true);
    expect(isAutomaticOpen({ userAgent: BROWSER, asOrganization: "Apple Inc.", method: "GET" })).toBe(true);
    expect(isAutomaticOpen({ userAgent: "Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)", asOrganization: "Google LLC", method: "GET" })).toBe(false);
    expect(isAutomaticOpen({ userAgent: BROWSER, asOrganization: "Deutsche Telekom AG", method: "GET" })).toBe(false);
    expect(isAutomaticClick({ userAgent: BROWSER, asOrganization: "", method: "GET" }, 5_000, false)).toBe(true); // zu schnell
    expect(isAutomaticClick({ userAgent: BROWSER, asOrganization: "", method: "HEAD" }, 600_000, false)).toBe(true);
    expect(isAutomaticClick({ userAgent: BROWSER, asOrganization: "Proofpoint, Inc.", method: "GET" }, 600_000, false)).toBe(true);
    expect(isAutomaticClick({ userAgent: BROWSER, asOrganization: "", method: "GET" }, 600_000, true)).toBe(true); // Serie
    expect(isAutomaticClick({ userAgent: BROWSER, asOrganization: "Vodafone", method: "GET" }, 600_000, false)).toBe(false);
  });
});

class FakeQueue {
  jobs: SendJob[] = [];
  async sendBatch(msgs: { body: SendJob }[]) {
    this.jobs.push(...msgs.map((m) => m.body));
  }
}

describe("Öffnungs- und Klickmessung", () => {
  it("misst Öffnungen/Klicks je Empfänger, trennt automatische Abrufe und setzt Interessen", async () => {
    const queue = new FakeQueue();
    const testEnv = { ...env, SEND_QUEUE: queue as unknown as Queue<SendJob> } as Env;
    const publicEnv = { ...env, WORKER_ROLE: "public" } as Env;
    const app = createApp({ accessKeys: () => keys });
    const call = async (path: string, method = "GET", body?: unknown) =>
      app.request(`/api/admin${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, testEnv);

    const city = `Trackort-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const ids = ["a", "b"].map((k) => `trk-${city}-${k}`.toLowerCase());
    for (const id of ids) {
      await env.DB.prepare(`INSERT INTO contacts (id, email, first_name, status, city, created_at, updated_at) VALUES (?, ?, 'X', 'subscribed', ?, ?, ?)`)
        .bind(id, `${id}@example.test`, city, now, now)
        .run();
    }
    const seg = (await (await call("/segments", "POST", { name: `Ort ${city}`, definition: { match: "all", rules: [{ field: "city", op: "any", values: [city] }] } })).json()) as { id: string };
    const camp = (await (await call("/campaigns", "POST", { name: "Trackingtest" })).json()) as { id: string };
    const interest = `Wärmepumpe ${city}`;
    const html = `<html><body><p>Hallo</p><a href="https://shop.example/wp">Jetzt informieren</a> <a href="https://shop.example/pv">PV</a>
      <p>Musterstraße 1</p><a href="{{unsubscribe_url}}">Abmelden</a></body></html>`;
    const design = { version: 2, blocks: [{ id: "b1", type: "button", label: "Jetzt informieren", href: "https://shop.example/wp", interest }] };
    expect((await call(`/campaigns/${camp.id}`, "PUT", { subject: "Test", segment_id: seg.id, html, text: "Hallo {{unsubscribe_url}} Musterstraße 1", design })).status).toBe(200);
    expect((await call(`/campaigns/${camp.id}/send`, "POST", {})).status).toBe(200);

    const provider = new RecordingMailProvider();
    for (const j of queue.jobs) await processSendJob(testEnv, j, provider);
    expect(provider.sent).toHaveLength(2);
    const links = provider.sent.map((m) => {
      const clicks = [...m.html.matchAll(/https:\/\/go\.example\.test\/t\/c\/([^"/]+)\/(\d)/g)].map((x) => x[0]);
      const pixel = m.html.match(/https:\/\/go\.example\.test\/t\/o\/[^"]+/)![0];
      return { to: m.to, clicks, pixel };
    });
    expect(links[0]!.clicks).toHaveLength(2);
    expect(links[0]!.pixel).not.toContain("__PV");
    expect(provider.sent[0]!.html).not.toContain("shop.example"); // Ziele nur über Weiterleitung
    expect(provider.sent[0]!.html).not.toContain("@example.test"); // keine Adresse in Links

    const ago = new Date(Date.now() - 10 * 60_000).toISOString();
    await env.DB.prepare(`UPDATE messages SET sent_at = ? WHERE campaign_id = ?`).bind(ago, camp.id).run();

    const get = (url: string, ua = BROWSER, method = "GET") => app.request(url.replace("https://go.example.test", ""), { method, headers: { "user-agent": ua } }, publicEnv);

    // Empfänger A: Apple-Vorabladen (nur automatisch), dann echte Öffnung, echter Klick auf den Interessen-Button.
    const a = links.find((l) => l.to.startsWith(ids[0]!))!;
    const px = await get(a.pixel, "Mozilla/5.0");
    expect(px.status).toBe(200);
    expect(px.headers.get("content-type")).toBe("image/gif");
    await get(a.pixel);
    await get(a.pixel); // zweite Öffnung zählt nicht doppelt
    const click = await get(a.clicks[0]!);
    expect(click.status).toBe(302);
    expect(click.headers.get("location")).toBe("https://shop.example/wp");

    // Empfänger B: Scanner ruft beide Links sofort hintereinander ab → automatisch, kein Interesse.
    const b = links.find((l) => l.to.startsWith(ids[1]!))!;
    expect((await get(b.clicks[0]!, "Mozilla/5.0 (compatible; scanner)", "HEAD")).status).toBe(302);
    await get(b.clicks[0]!);
    await get(b.clicks[1]!);

    // Ungültige Kennung / Linknummer: kein Weiterleiten auf beliebige Ziele.
    expect((await get(a.clicks[0]!.replace(/\/0$/, "/9"))).status).toBe(404);
    expect((await get(a.clicks[0]!.replace(/(\/t\/c\/[0-9A-F]{26})\.[^/]+\//, "$1.AAAA/"))).status).toBe(404);

    const tagged = await env.DB.prepare(
      `SELECT ct.contact_id FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE t.name = ? ORDER BY ct.contact_id`,
    )
      .bind(`Interesse: ${interest}`)
      .all<{ contact_id: string }>();
    expect(tagged.results.map((r) => r.contact_id)).toEqual([ids[0]]);

    const stats = (await (await call(`/campaigns/${camp.id}/stats`)).json()) as { stats: Record<string, unknown> & { links: Record<string, unknown>[]; interests: unknown[] } };
    expect(stats.stats).toMatchObject({ reached: 2, opened: 1, autoOpenedOnly: 0, clicked: 1, scannerOnly: 1 });
    expect(stats.stats.links).toEqual([
      expect.objectContaining({ idx: 0, url: "https://shop.example/wp", label: "Jetzt informieren", interest, clicks: 1, uniqueClicks: 1, autoClicks: 1 }),
      expect.objectContaining({ idx: 1, url: "https://shop.example/pv", interest: null, clicks: 0, autoClicks: 1 }),
    ]);
    expect(stats.stats.interests).toEqual([{ interest, contacts: 1 }]);

    const detail = (await (await call(`/campaigns/${camp.id}`)).json()) as { interests: string[] };
    expect(detail.interests).toContain("Wärmepumpe"); // Auswahlliste aus den Einstellungen
    const list = (await (await call(`/campaigns`)).json()) as { items: { id: string; opened: number; clicked: number; reached: number }[] };
    expect(list.items.find((i) => i.id === camp.id)).toMatchObject({ reached: 2, opened: 1, clicked: 1 });
  });

  it("verwaltet die Auswahlliste der Interessen", async () => {
    const app = createApp({ accessKeys: () => keys });
    const call = async (method: string, body?: unknown) =>
      app.request(`/api/admin/interests`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, env);
    const first = (await (await call("GET")).json()) as { items: string[]; counts: Record<string, number> };
    expect(first.items).toContain("Photovoltaik");
    expect((await call("PUT", { items: ["Wallbox", " wallbox "] })).status).toBe(400);
    expect((await call("PUT", { items: "x" })).status).toBe(400);
    const saved = (await (await call("PUT", { items: ["  Wärmepumpe ", "", "Balkonkraftwerk"] })).json()) as { items: string[] };
    expect(saved.items).toEqual(["Wärmepumpe", "Balkonkraftwerk"]);
    expect(((await (await call("GET")).json()) as { items: string[] }).items).toEqual(["Wärmepumpe", "Balkonkraftwerk"]);
    await env.DB.prepare(`DELETE FROM settings WHERE key = 'interests'`).run();
  });

  it("liefert das Pixel auch bei ungültiger Kennung", async () => {
    const app = createApp({ accessKeys: () => keys });
    const r = await app.request("/t/o/XYZ", {}, { ...env, WORKER_ROLE: "public" } as Env);
    expect(r.status).toBe(200); // Pixel immer, ungültige Kennung wird ignoriert
  });
});
