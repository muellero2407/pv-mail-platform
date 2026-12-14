import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { enrichContacts } from "../src/enrichment/engine.js";
import { chooseGridOperator, placeKey, type PostalGridRow } from "../src/enrichment/grid.js";
import { countRecipients } from "../src/segments/query.js";
import type { Env } from "../src/env.js";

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

describe("Netzbetreiber: Regeln", () => {
  it("normalisiert Ortsnamen wie das Erzeugungsskript", () => {
    expect(placeKey("Bad Königshofen i.Grabfeld")).toBe("badkoenigshofenigrabfeld");
    expect(placeKey("Frankfurt (Oder)")).toBe("frankfurt");
    expect(placeKey("Groß-Umstadt")).toBe("grossumstadt");
  });

  it("wählt bei gemischter PLZ nach Ort, sonst den größten Anteil", () => {
    const rows: PostalGridRow[] = [
      { plz: "11111", place_key: "", mastr_id: "SNB100", units: 70, share: 70 },
      { plz: "11111", place_key: "", mastr_id: "SNB200", units: 30, share: 30 },
      { plz: "11111", place_key: "stadtamsee", mastr_id: "SNB200", units: 28, share: 93.3 },
      { plz: "11111", place_key: "stadtamsee", mastr_id: "SNB100", units: 2, share: 6.7 },
      { plz: "11111", place_key: "dorf", mastr_id: "SNB100", units: 70, share: 100 },
    ];
    expect(chooseGridOperator(rows, "Stadt am See")).toEqual({ id: "SNB200", share: 93.3, byPlace: true });
    expect(chooseGridOperator(rows, "Stadtamsee-Nord")).toMatchObject({ id: "SNB200", byPlace: true }); // Anfang passt
    expect(chooseGridOperator(rows, "Unbekannt")).toEqual({ id: "SNB100", share: 70, byPlace: false });
    expect(chooseGridOperator(rows, null)).toMatchObject({ id: "SNB100", byPlace: false });
    expect(chooseGridOperator([], "Dorf")).toBeNull();
  });
});

describe("Netzbetreiber: Kontakte", () => {
  it("ordnet zu, lässt Handzuordnungen stehen und filtert in Zielgruppen", async () => {
    const app = createApp({ accessKeys: () => keys });
    const e = env as Env;
    const call = async (path: string, method = "GET", body?: unknown) =>
      app.request(`/api/admin${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, e);
    const db = env.DB;
    const n = String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
    const plz = String(10000 + Math.floor(Math.random() * 89999));
    const [a, b] = [`SNB9${n}1`, `SNB9${n}2`];
    const iso = new Date().toISOString();
    await db.batch([
      db.prepare(`DELETE FROM postal_grid_operators WHERE plz = ?`).bind(plz),
      db.prepare(`INSERT INTO grid_operators (mastr_id, name, city, portal_url, solar_units) VALUES (?, 'Stadtwerke Test', 'Stadt', 'https://portal.example.test', 10), (?, 'Regionalnetz Test', 'Land', NULL, 50)`).bind(a, b),
      db
        .prepare(
          `INSERT INTO postal_grid_operators (plz, place_key, mastr_id, units, share) VALUES (?, '', ?, 60, 60), (?, '', ?, 40, 40), (?, 'stadt', ?, 38, 95), (?, 'stadt', ?, 2, 5)`,
        )
        .bind(plz, b, plz, a, plz, a, plz, b),
    ]);
    const ids = ["s", "l", "m"].map((x) => `grid-${x}-${n}`);
    await db.batch(
      ids.map((id, i) =>
        db
          .prepare(`INSERT INTO contacts (id, email, postal_code, city, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'subscribed', ?, ?)`)
          .bind(id, `${id}@example.test`, plz, i === 0 ? "Stadt" : "Irgendwo", iso, iso),
      ),
    );
    await enrichContacts(db, ids);
    const get = (id: string) => db.prepare(`SELECT grid_operator_id, grid_operator_share, grid_operator_manual FROM contacts WHERE id = ?`).bind(id).first<Record<string, unknown>>();
    expect(await get(ids[0]!)).toMatchObject({ grid_operator_id: a, grid_operator_share: 95 });
    expect(await get(ids[1]!)).toMatchObject({ grid_operator_id: b, grid_operator_share: 60 });

    // Von Hand setzen → bleibt nach erneuter Anreicherung.
    const r = await call(`/grid/contacts/${ids[2]}`, "PUT", { mastrId: a });
    expect(r.status).toBe(200);
    const body = (await r.json()) as { grid: { manual: boolean; operator: { name: string }; inPostalCode: unknown[] } };
    expect(body.grid.manual).toBe(true);
    expect(body.grid.operator.name).toBe("Stadtwerke Test");
    expect(body.grid.inPostalCode).toHaveLength(2);
    await enrichContacts(db, ids);
    expect(await get(ids[2]!)).toMatchObject({ grid_operator_id: a, grid_operator_manual: 1, grid_operator_share: null });
    expect((await call(`/grid/contacts/${ids[2]}`, "PUT", { mastrId: "SNB0" })).status).toBe(400);

    // Zielgruppe „Netzbetreiber“.
    expect(await countRecipients(db, { version: 1, match: "all", rules: [{ field: "grid_operator", op: "any", values: [a] }] })).toBe(2);

    // Kontaktdetail, Einstellungsseite, Notizen, Suche, Kontaktliste.
    const d = (await (await call(`/crm/contacts/${ids[1]}`)).json()) as { grid: { operator: { mastr_id: string }; share: number } };
    expect(d.grid.operator.mastr_id).toBe(b);
    expect((await call(`/grid/operators/${a}/notes`, "PUT", { contact_name: "Frau Netz", portal_url: "http://unsicher" })).status).toBe(400);
    expect((await call(`/grid/operators/${a}/notes`, "PUT", { contact_name: "Frau Netz", portal_url: "https://anmeldung.example.test" })).status).toBe(200);
    const s = (await (await call(`/grid`)).json()) as { operators: { mastr_id: string; contacts: number; note_contact_name: string | null }[] };
    expect(s.operators.find((o) => o.mastr_id === a)).toMatchObject({ contacts: 2, note_contact_name: "Frau Netz" });
    const found = (await (await call(`/grid/search?plz=${plz}&q=Regional`)).json()) as { items: { mastr_id: string }[] };
    expect(found.items.map((x) => x.mastr_id).slice(0, 2)).toEqual([b, a]); // Netzbetreiber der PLZ zuerst
    const list = (await (await call(`/crm/contacts?grid=${b}`)).json()) as { total: number };
    expect(list.total).toBe(1);
    const byPlz = (await (await call(`/crm/contacts?plz=${plz}`)).json()) as { total: number };
    expect(byPlz.total).toBeGreaterThanOrEqual(3);
    const both = (await (await call(`/crm/contacts?plz=${plz}&grid=${b}`)).json()) as { total: number };
    expect(both.total).toBe(1);
    expect((await call(`/crm/contacts?plz=1234`)).status).toBe(400);

    // Zurück auf automatisch.
    await call(`/grid/contacts/${ids[2]}`, "PUT", { mastrId: null });
    await enrichContacts(db, ids);
    expect(await get(ids[2]!)).toMatchObject({ grid_operator_id: b, grid_operator_manual: 0 });
  });
});
