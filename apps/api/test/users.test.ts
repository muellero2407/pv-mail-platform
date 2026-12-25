import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { requiredPermission } from "../src/auth/permissions.js";
import { countRows } from "./helpers.js";

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey as CryptoKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
  await env.DB.prepare(`DELETE FROM admin_users`).run();
});
// Andere Testdateien erwarten den Einrichtungsmodus (keine Benutzer).
afterAll(async () => {
  await env.DB.prepare(`DELETE FROM admin_users`).run();
});

const app = () => createApp({ accessKeys: () => keys });

async function as(email: string, init: RequestInit & { json?: unknown } = {}): Promise<RequestInit> {
  const t = await new SignJWT({ email })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setSubject(`sub-${email}`)
    .setIssuer("https://test-team.cloudflareaccess.com")
    .setAudience("test-aud")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
  const { json, ...rest } = init;
  return {
    ...rest,
    headers: { "cf-access-jwt-assertion": t, "content-type": "application/json" },
    ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
  };
}
const call = async (email: string, path: string, init: RequestInit & { json?: unknown } = {}) => app().request(`/api/admin${path}`, await as(email, init), env);

describe("Berechtigungs-Regeln", () => {
  it("ordnet Anfragen den richtigen Rechten zu", () => {
    expect(requiredPermission("GET", "/campaigns")).toBe("view");
    expect(requiredPermission("PUT", "/campaigns/abc")).toBe("content.edit");
    expect(requiredPermission("POST", "/campaigns/abc/send")).toBe("newsletter.send");
    expect(requiredPermission("PUT", "/campaigns/attribution")).toBe("settings");
    expect(requiredPermission("POST", "/segments/analyze")).toBe("view");
    expect(requiredPermission("PUT", "/automations/x")).toBe("automations.edit");
    expect(requiredPermission("PUT", "/leads/x")).toBe("contacts.edit");
    expect(requiredPermission("POST", "/crm-write/contacts/x/note")).toBe("contacts.edit");
    expect(requiredPermission("PUT", "/crm-write/settings")).toBe("settings");
    expect(requiredPermission("PUT", "/mastr/registrations/photovate")).toBe("settings");
    expect(requiredPermission("POST", "/mastr/registrations/SEE123/link")).toBe("contacts.edit");
    expect(requiredPermission("DELETE", "/suppressions/x")).toBe("settings");
    expect(requiredPermission("POST", "/ads/changes/apply")).toBe("ads.control");
    expect(requiredPermission("GET", "/backup")).toBe("export");
    expect(requiredPermission("GET", "/users")).toBe("users");
    expect(requiredPermission("PUT", "/newsletter-topics")).toBe("content.edit");
    expect(requiredPermission("PUT", "/newsletter-topics/contacts/x")).toBe("contacts.edit");
    expect(requiredPermission("POST", "/map/basemap/start")).toBe("settings");
    expect(requiredPermission("PUT", "/survey/settings")).toBe("content.edit");
    expect(requiredPermission("POST", "/irgendwas/neues")).toBe("settings");
  });
});

describe("Benutzerverwaltung", () => {
  const admin = "Chef@Firma.test";
  const marketing = "marketing@firma.test";
  const viewer = "lesen@firma.test";

  it("ohne Benutzer: Einrichtungsmodus mit vollem Zugriff", async () => {
    const res = await call("irgendwer@firma.test", "/me");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ account: { role: "admin", setup: true } });
  });

  it("der erste Eintrag macht den Anlegenden zum Administrator", async () => {
    const res = await call(admin, "/users", { method: "POST", json: { email: marketing, name: "Marketing", role: "marketing" } });
    expect(res.status).toBe(201);
    const rows = await env.DB.prepare(`SELECT email, role FROM admin_users ORDER BY email`).all<{ email: string; role: string }>();
    expect(rows.results).toEqual([
      { email: "chef@firma.test", role: "admin" },
      { email: marketing, role: "marketing" },
    ]);
    expect(await countRows("events", "type = 'user.created'")).toBeGreaterThanOrEqual(2);
  });

  it("nicht eingetragene Adressen haben keinen Zugang mehr", async () => {
    const res = await call("fremd@firma.test", "/me");
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "no_access" });
  });

  it("Rechte werden je Rolle geprüft", async () => {
    expect((await call(admin, "/users", { method: "POST", json: { email: viewer, role: "viewer" } })).status).toBe(201);
    expect((await call(admin, "/users", { method: "POST", json: { email: viewer, role: "viewer" } })).status).toBe(409);

    // Nur lesen: ansehen ja, ändern nein.
    expect((await call(viewer, "/me")).status).toBe(200);
    expect((await call(viewer, "/segments")).status).toBe(200);
    const denied = await call(viewer, "/segments", { method: "POST", json: { name: "X", definition: { match: "all", rules: [] } } });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: "forbidden", permission: "content.edit" });

    // Marketing: keine Benutzerverwaltung, keine Systemeinstellungen.
    expect((await call(marketing, "/users")).status).toBe(403);
    expect((await call(marketing, "/scoring", { method: "PUT", json: {} })).status).toBe(403);
    expect((await call(marketing, "/backup")).status).toBe(403);
    expect((await call(marketing, "/segments", { method: "POST", json: { name: "Alle", definition: { match: "all", rules: [] } } })).status).not.toBe(403);
  });

  it("der letzte Administrator bleibt erhalten, gesperrte Nutzer kommen nicht herein", async () => {
    const self = encodeURIComponent("chef@firma.test");
    expect((await call(admin, `/users/${self}`, { method: "PUT", json: { role: "viewer" } })).status).toBe(409);
    expect((await call(admin, `/users/${self}`, { method: "DELETE" })).status).toBe(409);

    expect((await call(admin, `/users/${encodeURIComponent(viewer)}`, { method: "PUT", json: { active: false } })).status).toBe(200);
    expect((await call(viewer, "/me")).status).toBe(403);

    expect((await call(admin, `/users/${encodeURIComponent(marketing)}`, { method: "PUT", json: { role: "admin" } })).status).toBe(200);
    expect((await call(marketing, "/users")).status).toBe(200);
    expect((await call(marketing, `/users/${self}`, { method: "DELETE" })).status).toBe(200);
    expect(await countRows("admin_users", "email = 'chef@firma.test'")).toBe(0);
  });
});
