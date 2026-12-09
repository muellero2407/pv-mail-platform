import { env } from "cloudflare:test";
import { crmContact, FakeCrmAdapter, type CrmAdapter } from "@pv/shared";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";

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

const uid = () => crypto.randomUUID();

/** Fake-CRM mit eigenem Namensraum je Test (Speicher ist zwischen Tests nicht isoliert). */
function fakeCrm(contacts = 3): CrmAdapter {
  const fake = new FakeCrmAdapter(
    Array.from({ length: contacts }, (_, i) => {
      const id = uid();
      return crmContact({ externalId: id, email: `adm-${i}-${id}@example.test`, emails: [`adm-${i}-${id}@example.test`], lastName: `Admin${i}`, city: "Teststadt" });
    }),
    [],
    { dealStatuses: [{ id: `st-${uid()}`, name: "New" }], sources: [], tags: [], projectTypes: [] },
  );
  const system = `adm-${uid()}`;
  return new Proxy(fake, { get: (t, p, r) => (p === "name" ? system : Reflect.get(t, p, r)) });
}

const appWith = (crm?: CrmAdapter) => createApp({ accessKeys: () => keys, crmAdapter: crm ? () => crm : undefined });

describe("Admin-Seite Photovate", () => {
  it("verlangt Anmeldung", async () => {
    expect((await appWith(fakeCrm()).request("/api/admin/crm/status", {}, env)).status).toBe(401);
    const res = await appWith(fakeCrm()).request("/api/admin/crm/sync", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }, env);
    expect(res.status).toBe(401);
  });

  it("meldet „nicht eingerichtet“ ohne Photovate-Schlüssel", async () => {
    const res = await appWith().request("/api/admin/crm/status", { headers: await auth() }, env);
    expect(await res.json()).toMatchObject({ configured: false });
    const sync = await appWith().request("/api/admin/crm/sync", { method: "POST", headers: await auth(), body: "{}" }, env);
    expect(sync.status).toBe(400);
  });

  it("Jetzt abgleichen startet einen Lauf, den die Seite Etappe für Etappe bis zum Ende treibt", async () => {
    const crm = fakeCrm(3);
    const app = appWith(crm);

    const start = await app.request("/api/admin/crm/sync", { method: "POST", headers: await auth(), body: JSON.stringify({ kind: "full" }) }, env);
    expect(start.status).toBe(202);
    const started = (await start.json()) as { jobId: string; status: string };
    expect(started.jobId).toBeTruthy();

    // Zweiter Klick während des Laufs startet keinen zweiten Lauf
    const again = (await (await app.request("/api/admin/crm/sync", { method: "POST", headers: await auth(), body: "{}" }, env)).json()) as { jobId: string };
    expect(again.jobId).toBe(started.jobId);

    let status = "running";
    for (let i = 0; i < 20 && status === "running"; i++) {
      const r = (await (await app.request("/api/admin/crm/sync/step", { method: "POST", headers: await auth(), body: "{}" }, env)).json()) as { status: string | null };
      status = r.status ?? "idle";
    }
    expect(status).toBe("success");

    const s = (await (await app.request("/api/admin/crm/status", { headers: await auth() }, env)).json()) as {
      configured: boolean;
      jobs: { id: string; status: string; records_ok: number; triggered_by: string; stage: string }[];
      lookups: { kind: string; name: string }[];
      stats: { contacts: number };
    };
    expect(s.configured).toBe(true);
    expect(s.jobs[0]).toMatchObject({ id: started.jobId, status: "success", records_ok: 3, triggered_by: "admin:team@example.test" });
    expect(s.lookups).toEqual([expect.objectContaining({ kind: "deal_status", name: "New", deals: 0 })]);
    expect(s.stats.contacts).toBeGreaterThanOrEqual(3);

    // Ohne laufenden Lauf tut /sync/step nichts
    const idle = (await (await app.request("/api/admin/crm/sync/step", { method: "POST", headers: await auth(), body: "{}" }, env)).json()) as { action: string };
    expect(idle.action).toBe("idle");
  });

  it("Verbindungstest liefert nur Anzahlen; Kontaktliste sucht und ist nur lesbar", async () => {
    const crm = fakeCrm(2);
    const app = appWith(crm);
    const test = await app.request("/api/admin/crm/test", { method: "POST", headers: await auth(), body: "{}" }, env);
    expect(await test.json()).toMatchObject({ ok: true, counts: { dealStatuses: 1, sources: 0 } });

    await app.request("/api/admin/crm/sync", { method: "POST", headers: await auth(), body: "{}" }, env);
    for (let i = 0; i < 10; i++) await app.request("/api/admin/crm/sync/step", { method: "POST", headers: await auth(), body: "{}" }, env);

    const email = (crm as FakeCrmAdapter).contacts[1]!.email!;
    const res = await app.request(`/api/admin/crm/contacts?q=${encodeURIComponent(email.toUpperCase())}`, { headers: await auth() }, env);
    const body = (await res.json()) as { total: number; items: { email: string; status: string; last_name: string }[] };
    expect(body.total).toBe(1);
    expect(body.items[0]).toMatchObject({ email, status: "none", last_name: "Admin1" });

    expect((await app.request("/api/admin/crm/contacts", { method: "DELETE", headers: await auth() }, env)).status).toBe(404);
  });
});
