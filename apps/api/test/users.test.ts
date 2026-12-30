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
  await env.DB.prepare(`DELETE FROM settings WHERE key = 'roles'`).run();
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
    expect(requiredPermission("GET", "/campaigns")).toBe("newsletter:view");
    expect(requiredPermission("GET", "/campaigns/abc")).toEqual(["newsletter:view", "automations:view"]);
    expect(requiredPermission("PUT", "/campaigns/abc")).toEqual(["newsletter:edit", "automations:edit"]);
    expect(requiredPermission("POST", "/campaigns/abc/send")).toBe("newsletter.send");
    expect(requiredPermission("PUT", "/campaigns/attribution")).toBe("settings:edit");
    expect(requiredPermission("POST", "/segments/analyze")).toContain("segments:view");
    expect(requiredPermission("PUT", "/automations/x")).toBe("automations:edit");
    expect(requiredPermission("GET", "/leads")).toBe("leads:view");
    expect(requiredPermission("PUT", "/leads/x")).toBe("leads:edit");
    expect(requiredPermission("GET", "/crm/contacts")).toEqual(["contacts:view"]);
    expect(requiredPermission("GET", "/offers")).toBe("offers:view");
    expect(requiredPermission("POST", "/offers/mail")).toBe("offers:edit");
    expect(requiredPermission("GET", "/whatsapp/threads")).toBe("whatsapp:view");
    expect(requiredPermission("POST", "/crm-write/contacts/x/note")).toBe("contacts:edit");
    expect(requiredPermission("PUT", "/crm-write/settings")).toBe("settings:edit");
    expect(requiredPermission("PUT", "/mastr/registrations/photovate")).toBe("settings:edit");
    expect(requiredPermission("POST", "/mastr/registrations/SEE123/link")).toBe("market:edit");
    expect(requiredPermission("DELETE", "/suppressions/x")).toBe("delete");
    expect(requiredPermission("POST", "/ads/changes/apply")).toBe("ads.control");
    expect(requiredPermission("GET", "/backup")).toBe("export");
    expect(requiredPermission("GET", "/users")).toBe("users");
    expect(requiredPermission("PUT", "/newsletter-topics")).toBe("design:edit");
    expect(requiredPermission("PUT", "/newsletter-topics/contacts/x")).toBe("contacts:edit");
    expect(requiredPermission("POST", "/map/basemap/start")).toBe("settings:edit");
    expect(requiredPermission("PUT", "/survey/settings")).toBe("design:edit");
    expect(requiredPermission("GET", "/interests")).toBe("view");
    expect(requiredPermission("POST", "/irgendwas/neues")).toBe("settings:edit");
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
    expect(await denied.json()).toMatchObject({ error: "forbidden", permission: "segments:edit" });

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

  it("eigene Rollen: anlegen, Bereiche einstellen, unsichtbar = gesperrt, löschen erst ohne Benutzer", async () => {
    // marketing ist inzwischen Administrator (vorheriger Test).
    const created = await call(marketing, "/users/roles", { method: "POST", json: { name: "Innendienst", from: "sales" } });
    expect(created.status).toBe(201);
    const { role } = (await created.json()) as { role: { id: string; areas: Record<string, string> } };
    expect(role.id).toBe("innendienst");
    expect(role.areas.contacts).toBe("edit");
    expect((await call(marketing, "/users/roles", { method: "POST", json: { name: "innendienst" } })).status).toBe(409);
    expect((await call(marketing, "/users/roles/admin", { method: "PUT", json: { name: "X" } })).status).toBe(409);

    // Anfragen unsichtbar, Kontakte nur ansehen.
    const put = await call(marketing, "/users/roles/innendienst", { method: "PUT", json: { areas: { ...role.areas, leads: "none", contacts: "view" } } });
    expect(put.status).toBe(200);
    const inner = "innen@firma.test";
    expect((await call(marketing, "/users", { method: "POST", json: { email: inner, role: "innendienst" } })).status).toBe(201);
    expect((await call(marketing, "/users", { method: "POST", json: { email: "x@firma.test", role: "gibtsnicht" } })).status).toBe(400);

    const me = (await (await call(inner, "/me")).json()) as { account: { role: string; roleName: string; permissions: string[] } };
    expect(me.account).toMatchObject({ role: "innendienst", roleName: "Innendienst" });
    expect(me.account.permissions).toContain("contacts:view");
    expect(me.account.permissions).not.toContain("contacts:edit");
    expect((await call(inner, "/leads")).status).toBe(403);
    expect((await call(inner, "/crm/contacts")).status).toBe(200);
    expect((await call(inner, "/newsletter-topics/contacts/x", { method: "PUT", json: {} })).status).toBe(403);
    expect((await call(inner, "/offers")).status).toBe(200);

    // Löschen erst, wenn niemand die Rolle hat.
    expect((await call(marketing, "/users/roles/innendienst", { method: "DELETE" })).status).toBe(409);
    expect((await call(marketing, `/users/${encodeURIComponent(inner)}`, { method: "DELETE" })).status).toBe(200);
    expect((await call(marketing, "/users/roles/innendienst", { method: "DELETE" })).status).toBe(200);
    const list = (await (await call(marketing, "/users")).json()) as { roles: { id: string }[] };
    expect(list.roles.map((r) => r.id)).toEqual(["admin", "marketing", "sales", "viewer"]);
  });
});
