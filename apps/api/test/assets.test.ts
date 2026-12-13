import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { videoSource } from "../src/routes/assets.js";

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey as CryptoKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
});
async function token() {
  return new SignJWT({ email: "team@example.test" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setSubject("user-1")
    .setIssuer("https://test-team.cloudflareaccess.com")
    .setAudience("test-aud")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
}

const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

describe("Markenvorlage", () => {
  it("liefert die CI-Vorgaben und speichert nur gültige Werte", async () => {
    const app = createApp({ accessKeys: () => keys });
    const h = { "cf-access-jwt-assertion": await token(), "content-type": "application/json" };
    const first = (await (await app.request("/api/admin/brand", { headers: h }, env)).json()) as { brand: { primaryColor: string; textColor: string } };
    expect(first.brand).toMatchObject({ primaryColor: "#6FC724", textColor: "#404040" });

    const put = await app.request(
      "/api/admin/brand",
      { method: "PUT", headers: h, body: JSON.stringify({ brand: { primaryColor: "#123abc", textColor: "rot", font: "comic", footer: "Firma\nStraße 1", logoUrl: "https://evil.example/x.png" } }) },
      env,
    );
    const saved = ((await put.json()) as { brand: Record<string, unknown> }).brand;
    expect(saved).toMatchObject({ primaryColor: "#123ABC", textColor: "#404040", font: "arial", footer: "Firma\nStraße 1", logoUrl: null });
  });
});

describe("Bilder", () => {
  it("lädt hoch (nur mit Upload-Header) und liefert öffentlich aus", async () => {
    const app = createApp({ accessKeys: () => keys });
    const auth = { "cf-access-jwt-assertion": await token() };
    const noHeader = await app.request("/api/admin/assets", { method: "POST", headers: { ...auth, "content-type": "image/png" }, body: PNG }, env);
    expect(noHeader.status).toBe(415);

    const res = await app.request(
      "/api/admin/assets",
      { method: "POST", headers: { ...auth, "content-type": "image/png", "x-pv-upload": "1", "x-image-width": "1", "x-image-height": "1", "x-asset-name": encodeURIComponent("Dach mit Modulen.png") }, body: PNG },
      env,
    );
    expect(res.status).toBe(201);
    const { url } = (await res.json()) as { url: string };
    expect(url).toMatch(/^https:\/\/go\.example\.test\/f\/img\/[0-9A-Z]{26}\.png$/);

    const pub = await createApp().request(new URL(url).pathname, {}, { ...env, WORKER_ROLE: "public" });
    expect(pub.status).toBe(200);
    expect(pub.headers.get("content-type")).toBe("image/png");
    expect(pub.headers.get("cache-control")).toContain("immutable");
    expect(new Uint8Array(await pub.arrayBuffer())).toEqual(PNG);

    expect((await createApp().request("/f/img/abc.png", {}, { ...env, WORKER_ROLE: "public" })).status).toBe(404);
    const list = (await (await app.request("/api/admin/assets", { headers: auth }, env)).json()) as { items: { url: string; name: string }[] };
    expect(list.items.some((i) => i.url === url && i.name === "Dach mit Modulen.png")).toBe(true);

    const text = await app.request("/api/admin/assets", { method: "POST", headers: { ...auth, "content-type": "text/html", "x-pv-upload": "1" }, body: "<x>" }, env);
    expect(text.status).toBe(415);
  });

  it("erkennt Video-Adressen und holt Vorschaubilder nur von YouTube/Vimeo", async () => {
    expect(videoSource("https://youtu.be/dQw4w9WgXcQ?t=3")).toMatchObject({ provider: "youtube", id: "dQw4w9WgXcQ" });
    expect(videoSource("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toMatchObject({ id: "dQw4w9WgXcQ" });
    expect(videoSource("https://www.youtube.com/shorts/abcDEF12345")).toMatchObject({ id: "abcDEF12345" });
    expect(videoSource("https://vimeo.com/76979871")).toMatchObject({ provider: "vimeo", id: "76979871" });
    expect(videoSource("http://youtu.be/dQw4w9WgXcQ")).toBeNull();
    expect(videoSource("https://evil.example/watch?v=x")).toBeNull();

    const calls: string[] = [];
    const app = createApp({
      accessKeys: () => keys,
      videoFetch: async (url) => {
        calls.push(url);
        return url.includes("maxresdefault") ? new Response("", { status: 404 }) : new Response(PNG, { headers: { "content-type": "image/jpeg" } });
      },
    });
    const auth = { "cf-access-jwt-assertion": await token() };
    const res = await app.request(`/api/admin/assets/video-thumbnail?url=${encodeURIComponent("https://youtu.be/dQw4w9WgXcQ")}`, { headers: auth }, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-video-url")).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(calls).toEqual(["https://img.youtube.com/vi/dQw4w9WgXcQ/maxresdefault.jpg", "https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg"]);
    const bad = await app.request(`/api/admin/assets/video-thumbnail?url=${encodeURIComponent("https://example.com/v.mp4")}`, { headers: auth }, env);
    expect(bad.status).toBe(400);
  });
});

describe("HubSpot-Bildimport", () => {
  it("übernimmt Bilder nur von erlaubten Hosts, folgt Weiterleitungen nur dorthin", async () => {
    const calls: string[] = [];
    const app = createApp({
      accessKeys: () => keys,
      videoFetch: async (url) => {
        calls.push(url);
        if (url.startsWith("https://info.mueller-systems.eu/hs-fs/")) return new Response(null, { status: 301, headers: { location: "https://243.fs1.hubspotusercontent-eu1.net/hubfs/243/bild.png" } });
        if (url.startsWith("https://info.mueller-systems.eu/evil")) return new Response(null, { status: 302, headers: { location: "https://evil.example/x.png" } });
        if (url.includes("text")) return new Response("<html>", { headers: { "content-type": "text/html" } });
        return new Response(PNG, { headers: { "content-type": "image/png" } });
      },
    });
    const h = { "cf-access-jwt-assertion": await token(), "content-type": "application/json" };
    const post = (url: string) => app.request("/api/admin/assets/import-url", { method: "POST", headers: h, body: JSON.stringify({ url }) }, env);

    const ok = await post("https://info.mueller-systems.eu/hs-fs/hubfs/bild.png?width=1200");
    expect(ok.status).toBe(201);
    const body = (await ok.json()) as { url: string };
    expect(body.url).toMatch(/\/f\/img\/[0-9A-Z]{26}\.png$/);
    expect(calls).toEqual(["https://info.mueller-systems.eu/hs-fs/hubfs/bild.png?width=1200", "https://243.fs1.hubspotusercontent-eu1.net/hubfs/243/bild.png"]);

    expect((await post("https://evil.example/x.png")).status).toBe(400);
    expect((await post("http://info.mueller-systems.eu/hubfs/x.png")).status).toBe(400);
    expect((await post("https://info.mueller-systems.eu/evil")).status).toBe(400);
    expect((await post("https://info.mueller-systems.eu/hubfs/text.png")).status).toBe(502);
  });
});
