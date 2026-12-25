import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { RecordingMailProvider } from "./helpers.js";

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;
const provider = new RecordingMailProvider();

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey as CryptoKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" };
  keys = createLocalJWKSet({ keys: [jwk] });
});

const app = () => createApp({ accessKeys: () => keys, mailProvider: () => provider });

async function token(overrides: { aud?: string; iss?: string; exp?: string; email?: string } = {}) {
  return new SignJWT({ email: overrides.email ?? "team@example.test" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setSubject("user-1")
    .setIssuer(overrides.iss ?? "https://test-team.cloudflareaccess.com")
    .setAudience(overrides.aud ?? "test-aud")
    .setIssuedAt()
    .setExpirationTime(overrides.exp ?? "5m")
    .sign(privateKey);
}

describe("Cloudflare-Access-Middleware", () => {
  it("Health-Check ist öffentlich", async () => {
    const res = await app().request("/api/health", {}, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ok", db: "ok" });
  });

  it("Admin-API und Oberfläche verlangen ein gültiges JWT", async () => {
    expect((await app().request("/api/admin/me", {}, env)).status).toBe(401);
    expect((await app().request("/", {}, env)).status).toBe(401);
    expect((await app().request("/api/admin/me", { headers: { "cf-access-jwt-assertion": "kaputt" } }, env)).status).toBe(401);
  });

  it("akzeptiert ein gültiges JWT aus Header oder Cookie", async () => {
    const t = await token();
    const res = await app().request("/api/admin/me", { headers: { "cf-access-jwt-assertion": t } }, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ user: { email: "team@example.test", sub: "user-1" }, account: { role: "admin", setup: true } });
    const viaCookie = await app().request("/api/admin/me", { headers: { cookie: `CF_Authorization=${t}` } }, env);
    expect(viaCookie.status).toBe(200);
  });

  it("lehnt falsche Audience, falschen Aussteller und abgelaufene Tokens ab", async () => {
    for (const t of [await token({ aud: "andere-app" }), await token({ iss: "https://evil.cloudflareaccess.com" }), await token({ exp: "-1m" })]) {
      const res = await app().request("/api/admin/me", { headers: { "cf-access-jwt-assertion": t } }, env);
      expect(res.status).toBe(401);
    }
  });

  it("ist ohne Konfiguration geschlossen (fail closed)", async () => {
    const res = await app().request("/api/admin/me", { headers: { "cf-access-jwt-assertion": await token() } }, { ...env, ACCESS_AUD: "" });
    expect(res.status).toBe(503);
  });

  it("Dev-Login funktioniert nur bei ENVIRONMENT=development auf localhost", async () => {
    const devEnv = { ...env, ENVIRONMENT: "development", DEV_ACCESS_EMAIL: "dev@example.test" };
    expect((await app().request("http://localhost/api/admin/me", {}, devEnv)).status).toBe(200);
    expect((await app().request("https://admin.example.test/api/admin/me", {}, devEnv)).status).toBe(401);
    expect((await app().request("http://localhost/api/admin/me", {}, { ...devEnv, ENVIRONMENT: "production" })).status).toBe(401);
  });

  it("Testmail-Endpunkt sendet an die angegebene Adresse", async () => {
    const res = await app().request(
      "/api/admin/test-mail",
      { method: "POST", headers: { "cf-access-jwt-assertion": await token(), "content-type": "application/json" }, body: JSON.stringify({ to: "ziel@example.test" }) },
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "sent" });
    expect(provider.sent.at(-1)?.to).toBe("ziel@example.test");
    expect(provider.sent.at(-1)?.text).toContain("https://go.example.test/u/");
  });
});

describe("Öffentlicher Worker (WORKER_ROLE=public)", () => {
  const publicEnv = () => ({ ...env, WORKER_ROLE: "public" });

  it("liefert nur Health, Abmeldung und Webhooks aus", async () => {
    expect((await app().request("/api/health", {}, publicEnv())).status).toBe(200);
    expect((await app().request("/u/quatsch", {}, publicEnv())).status).toBe(400);
    expect((await app().request("/webhooks/ses", { method: "POST", body: "{}" }, publicEnv())).status).toBe(403);
  });

  it("sperrt Admin-API und Oberfläche – selbst mit gültigem JWT", async () => {
    const headers = { "cf-access-jwt-assertion": await token() };
    for (const path of ["/", "/index.html", "/api/admin/me", "/api/admin/test-mail", "/api/unknown", "/u", "/webhooks"]) {
      const res = await app().request(path, { headers }, publicEnv());
      expect(res.status, path).toBe(404);
    }
  });
});
