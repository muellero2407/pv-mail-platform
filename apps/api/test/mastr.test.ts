import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { addressMatches, splitStreet, streetKey, type Shard } from "../src/mastr/plants.js";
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

const gz = (o: unknown) => new Response(new Blob([JSON.stringify(o)]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();

/** Nachgebildete Admin-Assets: bekannte Dateien gzip-komprimiert, sonst die SPA-Seite (wie in echt). */
function fakeAssets(files: Record<string, unknown>): Fetcher {
  return {
    fetch: async (input: RequestInfo | URL) => {
      const path = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).pathname;
      if (path in files) return new Response(await gz(files[path]), { headers: { "content-type": "application/gzip" } });
      return new Response("<!doctype html>", { headers: { "content-type": "text/html" } });
    },
    connect: () => {
      throw new Error("nicht benötigt");
    },
  } as unknown as Fetcher;
}

describe("Register-Anlagen: Regeln", () => {
  it("vergleicht Anschriften robust", () => {
    expect(streetKey("Hauptstraße")).toBe(streetKey("Hauptstr."));
    expect(streetKey("Am Mühlberg")).toBe("ammuehlberg");
    expect(splitStreet("Hauptstraße 12 a")).toEqual({ street: "Hauptstraße", house: "12a" });
    expect(splitStreet("Lindenweg 3-5")).toEqual({ street: "Lindenweg", house: "3-5" });
    expect(splitStreet("Postfach")).toBeNull();
    const shard: Shard = {
      asOf: "2026-12-13",
      plz: "11111",
      pv: [
        { n: "SEE100000000001", s: "b", kwp: 99, str: "Hauptstr.", hnr: "12a" },
        { n: "SEE100000000002", s: "b", kwp: 9 },
      ],
      sp: [{ n: "SEE100000000003", s: "b", kwh: 50, str: "Hauptstraße", hnr: "12 A" }],
    };
    expect(addressMatches(shard, "Hauptstraße", "12a").map((m) => m.unit.n)).toEqual(["SEE100000000001", "SEE100000000003"]);
    expect(addressMatches(shard, "Hauptstraße", "12")).toEqual([]);
  });
});

describe("Register-Anlagen: Kontakte", () => {
  it("schlägt per Anschrift vor, ordnet per Nummer zu und filtert in Zielgruppen", async () => {
    const app = createApp({ accessKeys: () => keys });
    const db = env.DB;
    const n = String(Math.floor(Math.random() * 1e9)).padStart(9, "0");
    const plz = String(10000 + Math.floor(Math.random() * 89999));
    const pvPrivate = `SEE1${n}01`;
    const spPrivate = `SEE1${n}02`;
    const pvFirm = `SEE1${n}03`;
    const ibn = `${new Date().getFullYear() - 19}-05-04`; // EEG endet nächstes Jahr
    const shard: Shard = {
      asOf: "2026-12-13",
      plz,
      pv: [
        { n: pvPrivate, s: "b", d: ibn, kwp: 9.8, mod: 28, ori: "Süd", ein: "Teileinspeisung (einschließlich Eigenverbrauch)", sp: 1 },
        { n: pvFirm, s: "b", d: "2020-01-01", kwp: 250, str: "Industriestraße", hnr: "7" },
      ],
      sp: [{ n: spPrivate, s: "b", d: "2022-03-01", kw: 5, kwh: 10.2, tech: "Lithium-Batterie", pv: pvPrivate }],
    };
    const e = {
      ...(env as Env),
      ASSETS: fakeAssets({ [`/data/mastr/${plz}.json.gz`]: shard, [`/data/mastr/${plz}.a.json.gz`]: { ...shard, pv: [shard.pv[1]], sp: [] } }),
    } as Env;
    const call = async (path: string, method = "GET", body?: unknown) =>
      app.request(`/api/admin${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, e);

    const iso = new Date().toISOString();
    const [priv, firm] = [`mp-${n}`, `mf-${n}`];
    await db.batch([
      db.prepare(`INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('mastr_data', ?, ?, 'test') ON CONFLICT (key) DO UPDATE SET value = excluded.value`).bind(JSON.stringify({ asOf: "2026-12-13", originPostalCode: "97631", radiusKm: 100, shards: 1, unitsWithAddress: 1 }), iso),
      db.prepare(`INSERT INTO mastr_postal_stats (plz, pv_units, pv_kwp, pv_with_storage, pv_eeg_ended, pv_eeg_ending, pv_new_12m, sp_units, sp_kwh) VALUES (?, 100, 1200, 15, 20, 10, 8, 15, 150)`).bind(plz),
      db.prepare(`INSERT INTO contacts (id, email, street, postal_code, city, status, created_at, updated_at) VALUES (?, ?, 'Gartenweg 3', ?, 'Ort', 'subscribed', ?, ?)`).bind(priv, `${priv}@example.test`, plz, iso, iso),
      db.prepare(`INSERT INTO contacts (id, email, street, postal_code, city, status, created_at, updated_at) VALUES (?, ?, 'Industriestr. 7', ?, 'Ort', 'subscribed', ?, ?)`).bind(firm, `${firm}@example.test`, plz, iso, iso),
    ]);

    // Öffnen → Adressabgleich: Firma bekommt einen Vorschlag, Privatperson nicht (keine Anschrift im Register).
    const f = (await (await call(`/mastr/contacts/${firm}`)).json()) as { plants: { mastr_nr: string; status: string; data: Record<string, unknown> }[]; market: { pv_units: number } };
    expect(f.plants.map((p) => [p.mastr_nr, p.status])).toEqual([[pvFirm, "suggested"]]);
    expect(f.plants[0]!.data.str).toBeUndefined(); // Anschrift wird nicht gespeichert
    expect(f.market.pv_units).toBe(100);
    const p0 = (await (await call(`/mastr/contacts/${priv}`)).json()) as { plants: unknown[] };
    expect(p0.plants).toEqual([]);

    // Vorschlag bestätigen.
    const sug = (await (await call(`/mastr/suggestions`)).json()) as { items: { contact_id: string; mastr_nr: string; street: string | null }[] };
    expect(sug.items.find((x) => x.contact_id === firm)).toMatchObject({ mastr_nr: pvFirm });
    expect((await call(`/crm/contacts?plants=foo`)).status).toBe(400);
    expect((await call(`/mastr/contacts/${firm}/plants/${pvFirm}`, "PUT", { status: "linked" })).status).toBe(200);
    const after = (await (await call(`/mastr/suggestions`)).json()) as { items: { contact_id: string }[] };
    expect(after.items.some((x) => x.contact_id === firm)).toBe(false);
    const linkedList = (await (await call(`/crm/contacts?plants=linked&limit=200`)).json()) as { items: { id: string }[] };
    expect(linkedList.items.some((x) => x.id === firm)).toBe(true);

    // Privatanlage per Nummer → gemeinsam registrierter Speicher kommt mit.
    expect((await call(`/mastr/contacts/${priv}/plants`, "POST", { nr: "SEE123" })).status).toBe(400);
    expect((await call(`/mastr/contacts/${priv}/plants`, "POST", { nr: "SEE999999999999" })).status).toBe(404);
    expect((await call(`/mastr/contacts/${priv}/plants`, "POST", { nr: pvPrivate, plz: "00001" })).status).toBe(404);
    expect((await call(`/mastr/contacts/${priv}/plants`, "POST", { nr: pvPrivate.toLowerCase() })).status).toBe(200);
    expect((await db.prepare(`SELECT COUNT(*) AS n FROM contact_plants WHERE contact_id = ? AND status = 'linked'`).bind(priv).first<{ n: number }>())?.n).toBe(2);
    const sum = await db.prepare(`SELECT plant_kwp, plant_storage_kwh, plant_has_storage, plant_commissioned FROM contacts WHERE id = ?`).bind(priv).first();
    expect(sum).toEqual({ plant_kwp: 9.8, plant_storage_kwh: 10.2, plant_has_storage: 1, plant_commissioned: ibn });

    // Zielgruppen.
    const count = (rules: unknown[]) => countRecipients(db, { version: 1, match: "all", rules: [{ field: "postal_code", op: "any", values: [plz] }, ...rules] } as never);
    expect(await count([{ field: "has_plant", op: "yes", values: [] }])).toBe(2);
    expect(await count([{ field: "plant_storage", op: "yes", values: [] }])).toBe(1);
    expect(await count([{ field: "eeg_end", op: "any", values: ["1"] }])).toBe(1);
    expect(await count([{ field: "eeg_end", op: "any", values: ["ended", "0"] }])).toBe(0);
    expect(await count([{ field: "market_storage_rate", op: "any", values: ["20"] }])).toBe(2); // 15 % < 20 %
    expect(await count([{ field: "market_eeg", op: "any", values: ["50"] }])).toBe(0); // nur 30

    // „Nicht zugehörig“ wird nicht erneut vorgeschlagen; Übersicht.
    await call(`/mastr/contacts/${firm}/plants/${pvFirm}`, "PUT", { status: "rejected" });
    await db.prepare(`UPDATE contacts SET plant_checked_at = NULL WHERE id = ?`).bind(firm).run();
    const f2 = (await (await call(`/mastr/contacts/${firm}`)).json()) as { plants: unknown[] };
    expect(f2.plants).toEqual([]);
    expect((await db.prepare(`SELECT plant_kwp FROM contacts WHERE id = ?`).bind(firm).first())?.plant_kwp).toBeNull();
    const o = (await (await call(`/mastr`)).json()) as { counts: { linked: number }; markets: { plz: string }[] };
    expect(o.counts.linked).toBeGreaterThanOrEqual(1);
    expect(o.markets.some((m) => m.plz === plz)).toBe(true);
    const step = (await (await call(`/mastr/match-step`, "POST", {})).json()) as { done: boolean };
    expect(typeof step.done).toBe("boolean");
  });
});

describe("Register-Anlagen: Betreibernummer", () => {
  it("ordnet alle Anlagen eines Betreibers (auch ohne Anschrift, mehrere PLZ) zu", async () => {
    const app = createApp({ accessKeys: () => keys });
    const db = env.DB;
    const n = String(Math.floor(Math.random() * 1e9)).padStart(9, "0");
    const abr = `ABR9${n}42`;
    const other = `ABR9${n}4`; // abr beginnt mit dieser Nummer → darf nicht mitgefunden werden
    const [plzA, plzB] = [String(10000 + Math.floor(Math.random() * 40000)), String(60000 + Math.floor(Math.random() * 30000))];
    const pvA = `SEE2${n}01`;
    const spA = `SEE2${n}02`;
    const pvB = `SEE2${n}03`;
    const pvOther = `SEE2${n}04`;
    const e = {
      ...(env as Env),
      ASSETS: fakeAssets({
        [`/data/mastr/abr/42.json.gz`]: { asOf: "2026-12-13", abr: { [abr]: [plzA, plzB] } },
        [`/data/mastr/abr/${other.slice(-2)}.json.gz`]: { asOf: "2026-12-13", abr: { [other]: [plzA] } },
        [`/data/mastr/${plzA}.json.gz`]: {
          asOf: "2026-12-13",
          plz: plzA,
          pv: [
            { n: pvA, s: "b", d: "2015-06-01", kwp: 8, sp: 1, b: abr },
            { n: pvOther, s: "b", d: "2016-06-01", kwp: 5, b: other },
          ],
          sp: [{ n: spA, s: "b", d: "2015-06-01", kwh: 7, pv: pvA, b: abr }],
        },
        [`/data/mastr/${plzB}.json.gz`]: { asOf: "2026-12-13", plz: plzB, pv: [{ n: pvB, s: "b", d: "2023-01-01", kwp: 4, b: abr }], sp: [] },
      }),
    } as Env;
    const call = async (path: string, method = "GET", body?: unknown) =>
      app.request(`/api/admin${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, e);
    const iso = new Date().toISOString();
    const cid = `mo-${n}`;
    await db.prepare(`INSERT INTO contacts (id, email, status, created_at, updated_at) VALUES (?, ?, 'subscribed', ?, ?)`).bind(cid, `${cid}@example.test`, iso, iso).run();

    expect((await call(`/mastr/contacts/${cid}/plants`, "POST", { nr: `ABR9${n}99` })).status).toBe(404);
    const r = await call(`/mastr/contacts/${cid}/plants`, "POST", { nr: ` ${abr.toLowerCase()} ` });
    expect(await r.json()).toEqual({ ok: true, units: 3 });
    const rows = await db.prepare(`SELECT mastr_nr, kind, plz, status, source FROM contact_plants WHERE contact_id = ? ORDER BY mastr_nr`).bind(cid).all();
    expect(rows.results).toEqual([
      { mastr_nr: pvA, kind: "pv", plz: plzA, status: "linked", source: "operator" },
      { mastr_nr: spA, kind: "storage", plz: plzA, status: "linked", source: "operator" },
      { mastr_nr: pvB, kind: "pv", plz: plzB, status: "linked", source: "operator" },
    ]);
    expect((await db.prepare(`SELECT plant_kwp, plant_storage_kwh FROM contacts WHERE id = ?`).bind(cid).first())).toEqual({ plant_kwp: 12, plant_storage_kwh: 7 });
  });
});

describe("Register-Anlagen: Betreiber-Import", () => {
  it("gleicht per Name + PLZ ab, übernimmt eindeutige und verknüpft die Anlagen", async () => {
    const app = createApp({ accessKeys: () => keys });
    const db = env.DB;
    const n = String(Math.floor(Math.random() * 1e9)).padStart(9, "0");
    const plz = String(10000 + Math.floor(Math.random() * 89999));
    const [abrA, abrB, abrC, abrD] = ["11", "12", "13", "14"].map((x) => `ABR8${n}${x}`) as [string, string, string, string];
    const pvA = `SEE3${n}01`;
    const pvD = `SEE3${n}02`;
    const files: Record<string, unknown> = {
      [`/data/mastr/${plz}.json.gz`]: { asOf: "2026-12-13", plz, pv: [{ n: pvA, s: "b", kwp: 9, b: abrA }, { n: pvD, s: "b", kwp: 6, b: abrD }], sp: [] },
    };
    for (const a of [abrA, abrD]) files[`/data/mastr/abr/${a.slice(-2)}.json.gz`] = { asOf: "2026-12-13", abr: { [a]: [plz] } };
    const e = { ...(env as Env), ASSETS: fakeAssets(files) } as Env;
    const call = async (path: string, method = "GET", body?: unknown) =>
      app.request(`/api/admin${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, e);
    const iso = new Date().toISOString();
    const ins = (id: string, first: string | null, last: string | null) =>
      db.prepare(`INSERT INTO contacts (id, email, first_name, last_name, postal_code, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'none', ?, ?)`).bind(id, `${id}@example.test`, first, last, plz, iso, iso);
    const [ca, cb1, cb2, cc, cd] = ["a", "b1", "b2", "c", "d"].map((x) => `op${x}-${n}`) as [string, string, string, string, string];
    await db.batch([ins(ca, "Erika", "Musterfrau"), ins(cb1, "Hans", "Doppel"), ins(cb2, "Hans", "Doppel"), ins(cc, "Jürgen", "Weiß"), ins(cd, "Otto", "Dritter")]);

    const rows = [
      { nr: abrA, name: "Erika Musterfrau", plz, city: "Ort", status: "Aktiviert" },
      { nr: abrB, name: "Hans Doppel", plz, city: "Ort", status: "Aktiviert" },
      { nr: abrC, name: "Anna Weiss", plz, city: "Ort", status: "Aktiviert" },
      { nr: abrD, name: "Niemand Bekannt", plz, city: "Ort", status: "Aktiviert" },
      { nr: "SOM1", name: "x", plz, city: null, status: null },
    ];
    const imp = (await (await call(`/mastr/operators/import`, "POST", { rows })).json()) as { accepted: number; counts: Record<string, number> };
    expect(imp.accepted).toBe(4);
    expect(imp.counts).toMatchObject({ suggested: 1, review: 2, none: 1 });
    type List = { items: { abr: string; match_status: string; match_quality: string | null; contact_id: string | null; candidates: string[]; plants_linked: number | null }[]; contacts: Record<string, { first_name: string }> };
    const get = async () => (await (await call(`/mastr/operators`)).json()) as List;
    const row = (l: List, abr: string) => l.items.find((x) => x.abr === abr)!;
    let l = await get();
    expect(row(l, abrA)).toMatchObject({ match_status: "suggested", contact_id: ca });
    expect(row(l, abrB)).toMatchObject({ match_status: "review", match_quality: "multiple" });
    expect(row(l, abrB).candidates.sort()).toEqual([cb1, cb2].sort());
    expect(row(l, abrC)).toMatchObject({ match_status: "review", match_quality: "lastname", candidates: [cc] });
    expect(l.contacts[cc]?.first_name).toBe("Jürgen");

    // Alle eindeutigen übernehmen (Schritte bis fertig) → Anlage verknüpft.
    for (let i = 0; i < 20; i++) {
      const r = (await (await call(`/mastr/operators/link-suggested`, "POST", {})).json()) as { done: boolean };
      if (r.done) break;
    }
    l = await get();
    expect(row(l, abrA)).toMatchObject({ match_status: "linked", plants_linked: 1 });
    expect((await db.prepare(`SELECT source, status FROM contact_plants WHERE contact_id = ? AND mastr_nr = ?`).bind(ca, pvA).first())).toEqual({ source: "operator", status: "linked" });
    const view = (await (await call(`/mastr/contacts/${ca}`)).json()) as { operators: { abr: string }[] };
    expect(view.operators).toEqual([{ abr: abrA, name: "Erika Musterfrau" }]);

    // Erneuter Import ändert Entscheidungen nicht.
    const imp2 = (await (await call(`/mastr/operators/import`, "POST", { rows })).json()) as { counts: Record<string, number> };
    expect(imp2.counts.linked).toBe(1);

    // Von Hand zuordnen (anderer Kontakt), lösen, ignorieren, wieder abgleichen.
    expect((await call(`/mastr/operators/${abrD}/link`, "POST", { contactId: "gibt-es-nicht" })).status).toBe(404);
    expect(await (await call(`/mastr/operators/${abrD}/link`, "POST", { contactId: cd })).json()).toEqual({ ok: true, units: 1, plants: "ok" });
    expect((await db.prepare(`SELECT plant_kwp FROM contacts WHERE id = ?`).bind(cd).first())?.plant_kwp).toBe(6);
    expect((await call(`/mastr/operators/${abrD}/link`, "DELETE")).status).toBe(200);
    expect((await db.prepare(`SELECT COUNT(*) AS n FROM contact_plants WHERE contact_id = ?`).bind(cd).first<{ n: number }>())?.n).toBe(0);
    expect(row(await get(), abrD)).toMatchObject({ match_status: "review", candidates: [cd] });
    await call(`/mastr/operators/${abrC}/ignored`, "PUT", { ignored: true });
    expect(row(await get(), abrC).match_status).toBe("ignored");
    await call(`/mastr/operators/${abrC}/ignored`, "PUT", { ignored: false });
    expect(row(await get(), abrC).match_status).toBe("review");
  });
});

describe("Register-Anlagen: Suche im Rohtext", () => {
  it("findet PV mit Speicher und Speicher mit PV ohne die Datei zu parsen", async () => {
    const { findInText } = await import("../src/mastr/plants.js");
    const text = JSON.stringify({
      asOf: "2026-12-13",
      plz: "11111",
      pv: [{ n: "SEE100000000010", s: "b", kwp: 5 }, { n: "SEE100000000011", s: "b", kwp: 7, ort: "A{b}" }],
      sp: [{ n: "SEE100000000020", s: "b", kwh: 8, pv: "SEE100000000011" }],
    });
    const a = findInText(text, "SEE100000000011");
    expect(a?.kind).toBe("pv");
    expect(a?.storages.map((x) => x.n)).toEqual(["SEE100000000020"]);
    const b = findInText(text, "SEE100000000020");
    expect(b?.kind).toBe("storage");
    expect(b?.pv?.n).toBe("SEE100000000011");
    expect(findInText(text, "SEE100000000001")).toBeNull();
    expect(findInText(text, "SEE10000000001")).toBeNull(); // Teilnummer zählt nicht
  });
});
