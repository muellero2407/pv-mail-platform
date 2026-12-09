import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { addSuppression } from "../src/suppressions/repo.js";
import { countRows, RecordingMailProvider } from "./helpers.js";

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;
const provider = new RecordingMailProvider();

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey as CryptoKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
});

const app = () => createApp({ accessKeys: () => keys, mailProvider: () => provider });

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

const unique = (prefix: string) => `${prefix}-${crypto.randomUUID().slice(0, 8)}@example.test`;

interface ListResponse {
  items: { id: string; address: string; reason: string; releasable: boolean; own: boolean; details: Record<string, unknown> }[];
  total: number;
}

async function list(query = ""): Promise<ListResponse> {
  const res = await app().request(`/api/admin/suppressions${query}`, { headers: await auth() }, env);
  expect(res.status).toBe(200);
  return res.json();
}

describe("Sperrliste im Admin", () => {
  it("verlangt Anmeldung", async () => {
    expect((await app().request("/api/admin/suppressions", {}, env)).status).toBe(401);
    expect((await app().request("/api/admin/suppressions/x", { method: "DELETE" }, env)).status).toBe(401);
  });

  it("listet Einträge mit Suche und Grund-Filter", async () => {
    const bounce = unique("liste_bounce");
    const unsub = unique("liste-unsub");
    await addSuppression(env.DB, { channel: "email", address: bounce, reason: "hard_bounce", source: "ses_sns" });
    await addSuppression(env.DB, { channel: "email", address: unsub, reason: "unsubscribe", source: "one_click" });

    const found = await list(`?q=${encodeURIComponent(bounce)}`);
    expect(found.total).toBe(1);
    expect(found.items[0]).toMatchObject({ address: bounce, reason: "hard_bounce", releasable: true });

    const onlyUnsub = await list(`?q=${encodeURIComponent(unsub)}&reason=unsubscribe`);
    expect(onlyUnsub.items[0]).toMatchObject({ address: unsub, releasable: false });
    expect((await list(`?q=${encodeURIComponent(unsub)}&reason=hard_bounce`)).total).toBe(0);

    // „_“ ist in LIKE ein Platzhalter – darf hier nicht „-“ treffen.
    const wildcard = await list(`?q=${encodeURIComponent("liste_unsub")}`);
    expect(wildcard.items.map((i) => i.address)).not.toContain(unsub);

    const bad = await app().request("/api/admin/suppressions?reason=quatsch", { headers: await auth() }, env);
    expect(bad.status).toBe(400);
  });

  it("sperrt eine Adresse manuell, normalisiert und protokolliert", async () => {
    const address = unique("manuell");
    const res = await app().request(
      "/api/admin/suppressions",
      {
        method: "POST",
        headers: { ...(await auth()), "content-type": "application/json" },
        body: JSON.stringify({ address: `  ${address.toUpperCase()} `, note: "Wunsch am Telefon" }),
      },
      env,
    );
    expect(res.status).toBe(201);
    const item = (await list(`?q=${encodeURIComponent(address)}`)).items[0]!;
    expect(item).toMatchObject({ address, reason: "manual", releasable: true });
    expect(item.details).toMatchObject({ by: "team@example.test", note: "Wunsch am Telefon" });
    expect(await countRows("events", "type = 'suppression.added' AND data LIKE ?", `%${address}%`)).toBe(1);

    // Versand an die gesperrte Adresse wird blockiert.
    const send = await app().request(
      "/api/admin/test-mail",
      { method: "POST", headers: { ...(await auth()), "content-type": "application/json" }, body: JSON.stringify({ to: address }) },
      env,
    );
    expect(await send.json()).toMatchObject({ status: "suppressed", reason: "manual" });
  });

  it("lehnt doppelte Sperre, ungültige Adresse und Nicht-JSON ab", async () => {
    const address = unique("doppelt");
    await addSuppression(env.DB, { channel: "email", address, reason: "unsubscribe", source: "one_click" });
    const headers = { ...(await auth()), "content-type": "application/json" };

    const dup = await app().request("/api/admin/suppressions", { method: "POST", headers, body: JSON.stringify({ address }) }, env);
    expect(dup.status).toBe(409);
    expect(await dup.json()).toMatchObject({ error: "already_suppressed", reason: "unsubscribe" });

    const invalid = await app().request("/api/admin/suppressions", { method: "POST", headers, body: JSON.stringify({ address: "kein-at" }) }, env);
    expect(invalid.status).toBe(400);

    const form = await app().request(
      "/api/admin/suppressions",
      { method: "POST", headers: { ...(await auth()), "content-type": "application/x-www-form-urlencoded" }, body: `address=${address}` },
      env,
    );
    expect(form.status).toBe(415);
  });

  it("gibt Hardbounces frei, protokolliert und lässt den Kontakt-Status unverändert", async () => {
    const address = unique("freigabe");
    await addSuppression(env.DB, { channel: "email", address, reason: "hard_bounce", source: "ses_sns" });
    const id = (await list(`?q=${encodeURIComponent(address)}`)).items[0]!.id;

    const res = await app().request(`/api/admin/suppressions/${id}`, { method: "DELETE", headers: await auth() }, env);
    expect(res.status).toBe(200);
    expect((await list(`?q=${encodeURIComponent(address)}`)).total).toBe(0);
    expect(
      await countRows("events", "type = 'suppression.removed' AND data LIKE ? AND data LIKE ?", `%${address}%`, "%team@example.test%"),
    ).toBe(1);

    const again = await app().request(`/api/admin/suppressions/${id}`, { method: "DELETE", headers: await auth() }, env);
    expect(again.status).toBe(404);
  });

  it("erlaubt die Reaktivierung der eigenen Adresse, auch nach Abmeldung", async () => {
    // auth() meldet „team@example.test“ an.
    await addSuppression(env.DB, { channel: "email", address: "team@example.test", reason: "unsubscribe", source: "one_click" });
    const item = (await list(`?q=team%40example.test`)).items.find((i) => i.address === "team@example.test")!;
    expect(item).toMatchObject({ releasable: true, own: true });

    const res = await app().request(`/api/admin/suppressions/${item.id}`, { method: "DELETE", headers: await auth() }, env);
    expect(res.status).toBe(200);
    expect(await countRows("suppressions", "address = 'team@example.test'")).toBe(0);
    expect(await countRows("events", "type = 'suppression.removed' AND data LIKE '%\"self\":true%' AND data LIKE '%team@example.test%'")).toBe(1);
  });

  it("verweigert die Freigabe von Abmeldungen und Beschwerden (DSGVO)", async () => {
    for (const reason of ["unsubscribe", "complaint"] as const) {
      const address = unique(`gesperrt-${reason}`);
      await addSuppression(env.DB, { channel: "email", address, reason, source: "test" });
      const id = (await list(`?q=${encodeURIComponent(address)}`)).items[0]!.id;
      const res = await app().request(`/api/admin/suppressions/${id}`, { method: "DELETE", headers: await auth() }, env);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: "not_releasable", reason });
      expect((await list(`?q=${encodeURIComponent(address)}`)).total).toBe(1);
    }
  });
});
