import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { Env } from "../src/env.js";
import { newId } from "../src/lib/ids.js";
import { recordVisit, runWebVisitCleanupTick, visitorToken, visitorTokenIfEnabled, withVisitorParam } from "../src/web/visits.js";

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

const SITE = "https://www.site.example.test";
const siteEnv = { ...env, FORM_ALLOWED_ORIGINS: `${SITE},https://other.example.test` } as Env;
const pubEnv = { ...siteEnv, WORKER_ROLE: "public" } as Env;

async function contact(): Promise<string> {
  const id = newId();
  const now = new Date().toISOString();
  await env.DB.prepare(`INSERT INTO contacts (id, email, first_name, status, created_at, updated_at) VALUES (?, ?, 'Vera', 'subscribed', ?, ?)`)
    .bind(id, `${id.toLowerCase()}@example.test`, now, now)
    .run();
  return id;
}

async function setEnabled(enabled: boolean) {
  const app = createApp({ accessKeys: () => keys });
  const res = await app.request("/api/admin/web-visits/settings", { method: "PUT", headers: await auth(), body: JSON.stringify({ enabled, serviceId: "MC-Besuche", retentionDays: 90 }) }, siteEnv);
  expect(res.status).toBe(200);
}

function beacon(body: unknown, origin = SITE) {
  return createApp().request("/f/v", { method: "POST", headers: { "content-type": "text/plain", origin }, body: JSON.stringify(body) }, pubEnv);
}

describe("Website-Besuche bekannter Kontakte", () => {
  it("liefert das Skript nur eingeschaltet und speichert nur gültige Aufrufe eigener Websites", async () => {
    await setEnabled(false);
    const off = await createApp().request("/f/v.js", {}, pubEnv);
    expect(off.status).toBe(200);
    expect(await off.text()).toContain("ausgeschaltet");

    const id = await contact();
    const t = await visitorToken(env.UNSUBSCRIBE_SECRET!, id);
    // Ausgeschaltet: nichts gespeichert, Antwort trotzdem 204
    expect((await beacon({ t, h: "www.site.example.test", p: "/" })).status).toBe(204);
    expect(await visitorTokenIfEnabled(siteEnv, id)).toBeNull();

    await setEnabled(true);
    const js = await (await createApp().request("/f/v.js", {}, pubEnv)).text();
    expect(js).toContain(`"mc-besuche"`);
    expect(js).toContain("hasConsent");
    expect(await visitorTokenIfEnabled(siteEnv, id)).toBe(t);

    const now = new Date("2026-12-14T10:00:00Z");
    const rec = (body: unknown, origin: string | null = SITE, at = now) => recordVisit(siteEnv, JSON.stringify(body), origin, ["site.example.test", "other.example.test"], at);
    expect(await rec({ t, h: "www.site.example.test", p: "/waermepumpe/?email=x@y.de#a", ti: "Wärmepumpe", r: "https://www.google.com/" })).toBe("stored");
    expect(await rec({ t, h: "www.site.example.test", p: "/waermepumpe/" }, SITE, new Date(now.getTime() + 10_000))).toBe("duplicate");
    expect(await rec({ t, h: "www.site.example.test", p: "/speicher/" }, SITE, new Date(now.getTime() + 60_000))).toBe("stored");
    // Fremde Website, abweichende Origin, gefälschte Kennung, fehlender Pfad
    expect(await rec({ t, h: "evil.example.test", p: "/" }, "https://evil.example.test")).toBe("ignored");
    expect(await rec({ t, h: "www.site.example.test", p: "/" }, "https://other.example.test")).toBe("ignored");
    expect(await rec({ t: t.slice(0, -2) + "AA", h: "www.site.example.test", p: "/" })).toBe("ignored");
    expect(await rec({ t, h: "www.site.example.test", p: "kein-pfad" })).toBe("ignored");
    expect(await rec({ t, h: "www.site.example.test", p: "/" }, null)).toBe("ignored");
    // Neuer Besuch nach 30 min Pause
    expect(await rec({ t, h: "other.example.test", p: "/" }, "https://other.example.test", new Date(now.getTime() + 45 * 60_000))).toBe("stored");

    const rows = await env.DB.prepare(`SELECT host, path, title, referrer_host, session_start FROM web_visits WHERE contact_id = ? ORDER BY created_at`)
      .bind(id)
      .all<{ host: string; path: string; title: string | null; referrer_host: string | null; session_start: number }>();
    expect(rows.results).toEqual([
      { host: "site.example.test", path: "/waermepumpe/", title: "Wärmepumpe", referrer_host: "google.com", session_start: 1 },
      { host: "site.example.test", path: "/speicher/", title: null, referrer_host: null, session_start: 0 },
      { host: "other.example.test", path: "/", title: null, referrer_host: null, session_start: 1 },
    ]);
    const ev = await env.DB.prepare(`SELECT COUNT(*) AS n FROM events WHERE type = 'web.visit' AND contact_id = ?`).bind(id).first<{ n: number }>();
    expect(ev?.n).toBe(2);

    // Über die öffentliche Adresse (Beacon) mit echter Zeit
    expect((await beacon({ t, h: "www.site.example.test", p: "/kontakt/" })).status).toBe(204);
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM web_visits WHERE contact_id = ? AND path = '/kontakt/'`).bind(id).first<{ n: number }>();
    expect(n?.n).toBe(1);

    // Kontaktfenster
    const app = createApp({ accessKeys: () => keys });
    const sum = (await (await app.request(`/api/admin/web-visits/contacts/${id}`, { headers: await auth() }, siteEnv)).json()) as {
      enabled: boolean;
      recent: { path: string }[];
    };
    expect(sum.enabled).toBe(true);
    expect(sum.recent[0]?.path).toBe("/kontakt/");
    const ov = (await (await app.request(`/api/admin/web-visits`, { headers: await auth() }, siteEnv)).json()) as { hosts: string[]; scriptUrl: string };
    expect(ov.hosts).toEqual(["site.example.test", "other.example.test"]);
    expect(ov.scriptUrl).toBe("https://go.example.test/f/v.js");

    // Aufbewahrung: 90 Tage
    const old = await contact();
    await env.DB.prepare(`INSERT INTO web_visits (id, contact_id, host, path, session_start, created_at) VALUES (?, ?, 'site.example.test', '/', 1, '2020-01-01T00:00:00.000Z')`)
      .bind(newId(), old)
      .run();
    expect(await runWebVisitCleanupTick(siteEnv)).toBeGreaterThanOrEqual(1);
    const left = await env.DB.prepare(`SELECT COUNT(*) AS n FROM web_visits WHERE contact_id = ?`).bind(old).first<{ n: number }>();
    expect(left?.n).toBe(0);
    await setEnabled(false);
  });

  it("hängt die Kennung nur an Links eigener Domains", () => {
    const hosts = ["site.example.test"];
    expect(withVisitorParam("https://www.site.example.test/a?x=1#top", hosts, "T")).toBe("https://www.site.example.test/a?x=1&mc_vid=T#top");
    expect(withVisitorParam("https://fremd.example.test/a", hosts, "T")).toBe("https://fremd.example.test/a");
    expect(withVisitorParam("mailto:a@b.de", hosts, "T")).toBe("mailto:a@b.de");
  });
});
