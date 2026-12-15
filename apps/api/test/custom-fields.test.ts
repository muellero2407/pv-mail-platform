import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadPersonalData, personalize } from "../src/lib/personalize.js";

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
const app = () => createApp({ accessKeys: () => keys });
const call = async (path: string, method = "GET", body?: unknown) =>
  app().request(`/api/admin${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, env);

const now = "2026-12-15T10:00:00.000Z";
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe("Eigene Felder", () => {
  it("legt Felder an, speichert Werte und nutzt sie in Zielgruppen, Import und Platzhaltern", async () => {
    const u = crypto.randomUUID().slice(0, 6);
    const city = `Feldstadt-${u}`;
    const p = (s: string) => `cf-${u}-${s}`;
    for (const k of ["a", "b", "c", "d"]) {
      await env.DB.prepare(
        `INSERT INTO contacts (id, photovate_id, email, status, city, attributes, source, created_at, updated_at) VALUES (?, ?, ?, 'subscribed', ?, '{}', 'photovate', ?, ?)`,
      )
        .bind(p(k), p(`pv-${k}`), `${p(k)}@example.test`, city, now, now)
        .run();
    }
    await env.DB.prepare(`UPDATE contacts SET plant_kwp = ? WHERE id = ?`).bind(8, p("a")).run();
    await env.DB.prepare(`UPDATE contacts SET plant_kwp = ? WHERE id = ?`).bind(25, p("b")).run();
    await env.DB.prepare(`UPDATE contacts SET plant_kwp = ? WHERE id = ?`).bind(45, p("c")).run();

    const create = async (body: unknown) => {
      const r = await call("/custom-fields", "POST", body);
      return { status: r.status, body: (await r.json()) as { id: string; key: string; error?: string } };
    };
    // Prüfungen
    expect((await create({ label: "", type: "text" })).body.error).toBe("label_missing");
    expect((await create({ label: "Vorname neu", key: "vorname", type: "text" })).body.error).toBe("key_reserved");
    expect((await create({ label: `Dach ${u}`, type: "select", options: [] })).body.error).toBe("options_missing");
    expect((await create({ label: `Klasse kaputt ${u}`, type: "calc", calc: { source: "plant_kwp", bands: [{ label: "x", max: 10 }, { label: "y", max: 5 }, { label: "z" }] } })).body.error).toBe(
      "calc_bands_invalid",
    );

    const roof = await create({ label: `Dachart ${u}`, type: "select", options: ["Ziegel", "Blech", "Flachdach"] });
    expect(roof.status).toBe(201);
    const contract = await create({ label: `Wartungsvertrag ${u}`, type: "boolean" });
    const usage = await create({ label: `Verbrauch ${u}`, type: "number", unit: "kWh" });
    const service = await create({ label: `Letzte Wartung ${u}`, type: "date" });
    const klass = await create({
      label: `Anlagenklasse ${u}`,
      type: "calc",
      calc: { source: "plant_kwp", bands: [{ label: "klein", max: 10 }, { label: "mittel", max: "30" }, { label: "groß", max: null }] },
    });
    expect(klass.status).toBe(201);
    const usageClass = await create({
      label: `Verbrauchsklasse ${u}`,
      type: "calc",
      calc: { source: `cf:${usage.body.id}`, bands: [{ label: "niedrig", max: 4000 }, { label: "hoch" }] },
    });
    expect(usageClass.status).toBe(201);
    // Gleicher Name → abgelehnt
    expect((await create({ label: `dachart ${u}`, type: "text" })).status).toBe(409);

    // Werte setzen (inkl. ungültiger Werte)
    const set = async (k: string, values: Record<string, unknown>) => call(`/custom-fields/contacts/${p(k)}`, "PUT", { values });
    expect((await set("a", { [roof.body.id]: "Stroh" })).status).toBe(400);
    expect((await set("a", { [klass.body.id]: "klein" })).status).toBe(400);
    expect((await set("a", { [service.body.id]: "31.02.2026" })).status).toBe(400);
    expect((await set("a", { [roof.body.id]: "ziegel", [contract.body.id]: "ja", [usage.body.id]: "3.500", [service.body.id]: day(-400).split("-").reverse().join(".") })).status).toBe(200);
    expect((await set("b", { [roof.body.id]: "Blech", [contract.body.id]: false, [usage.body.id]: "5200,5", [service.body.id]: day(-10) })).status).toBe(200);
    expect((await set("c", { [roof.body.id]: "Flachdach", [service.body.id]: day(20) })).status).toBe(200);
    const got = (await (await call(`/custom-fields/contacts/${p("a")}`)).json()) as { values: Record<string, string> };
    expect(got.values[roof.body.id]).toBe("Ziegel");
    expect(got.values[contract.body.id]).toBe("1");
    expect(got.values[usage.body.id]).toBe("3500");
    expect(got.values[service.body.id]).toBe(day(-400));
    // Leeren
    await set("c", { [roof.body.id]: "" });
    await set("c", { [roof.body.id]: "Flachdach" });

    const count = async (...rules: unknown[]) => {
      const r = await call("/segments/analyze", "POST", { definition: { match: "all", rules: [{ field: "city", op: "any", values: [city] }, ...rules] } });
      expect(r.status).toBe(200);
      return ((await r.json()) as { total: number }).total;
    };
    const f = (x: { body: { id: string } }) => `cf:${x.body.id}`;
    expect(await count({ field: f(roof), op: "any", values: ["Ziegel", "Blech"] })).toBe(2);
    expect(await count({ field: f(roof), op: "none", values: ["Ziegel"] })).toBe(3); // b, c, d (ohne Wert)
    expect(await count({ field: f(contract), op: "yes", values: [] })).toBe(1);
    expect(await count({ field: f(contract), op: "no", values: [] })).toBe(3);
    expect(await count({ field: f(usage), op: "gt", values: ["4000"] })).toBe(1);
    expect(await count({ field: f(usage), op: "between", values: ["3000", "6000"] })).toBe(2);
    expect(await count({ field: f(usage), op: "empty", values: [] })).toBe(2);
    expect(await count({ field: f(service), op: "older", values: ["365"] })).toBe(1);
    expect(await count({ field: f(service), op: "within", values: ["30"] })).toBe(1);
    expect(await count({ field: f(service), op: "next", values: ["30"] })).toBe(1);
    expect(await count({ field: f(service), op: "gt", values: [day(-30)] })).toBe(2);
    expect(await count({ field: f(klass), op: "any", values: ["mittel", "groß"] })).toBe(2);
    expect(await count({ field: f(klass), op: "none", values: ["klein"] })).toBe(3); // b, c und d (ohne Anlage)
    expect(await count({ field: f(usageClass), op: "any", values: ["hoch"] })).toBe(1);

    // Zählung je Wert für die Knöpfe
    const vals = (await (await call("/segments/values", "POST", { field: f(klass) })).json()) as { counts: Record<string, number> };
    expect(vals.counts.klein).toBeGreaterThanOrEqual(1);
    const opts = (await (await call("/segments/options")).json()) as Record<string, unknown>;
    expect(opts[f(roof)]).toEqual([
      { id: "Ziegel", name: "Ziegel" },
      { id: "Blech", name: "Blech" },
      { id: "Flachdach", name: "Flachdach" },
    ]);

    // Platzhalter
    const person = await loadPersonalData(env.DB, p("a"));
    expect(personalize(`{{${roof.body.key}}} / {{${contract.body.key}}} / {{${usage.body.key}}}`, person, "text")).toBe("Ziegel / ja / 3.500 kWh");
    const other = await loadPersonalData(env.DB, p("d"));
    expect(personalize(`{{${roof.body.key}|unbekannt}}`, other, "text")).toBe("unbekannt");

    // Import: Probelauf, dann echt (Zuordnung über Photovate-ID bzw. E-Mail)
    const rows = [
      { photovateId: p("pv-d"), values: { [roof.body.id]: "Blech", [contract.body.id]: "x" } },
      { email: `${p("c")}@EXAMPLE.test`, values: { [usage.body.id]: "1.200" } },
      { email: "niemand@example.test", values: { [roof.body.id]: "Blech" } },
      { photovateId: p("pv-b"), values: { [roof.body.id]: "Reet" } },
    ];
    const dry = (await (await call("/custom-fields/import", "POST", { rows, dryRun: true })).json()) as { matched: number; changed: number; errors: { row: number; error: string }[] };
    expect(dry.matched).toBe(3);
    expect(dry.changed).toBe(2);
    expect(dry.errors.map((e) => e.error).sort()).toEqual(["contact_not_found", "option_unknown"]);
    expect(await count({ field: f(roof), op: "any", values: ["Blech"] })).toBe(1); // Probelauf ändert nichts
    await call("/custom-fields/import", "POST", { rows });
    expect(await count({ field: f(roof), op: "any", values: ["Blech"] })).toBe(2);
    expect(await count({ field: f(usage), op: "lt", values: ["2000"] })).toBe(1);

    // Löschen: gesperrt, solange eine Zielgruppe oder ein berechnetes Feld es nutzt
    const seg = (await (await call("/segments", "POST", { name: `Mit Feld ${u}`, definition: { match: "all", rules: [{ field: f(roof), op: "any", values: ["Blech"] }] } })).json()) as { id: string };
    let del = await call(`/custom-fields/${roof.body.id}`, "DELETE");
    expect(del.status).toBe(409);
    expect(((await del.json()) as { usedBy: string[] }).usedBy[0]).toContain("Zielgruppe");
    expect((await call(`/custom-fields/${usage.body.id}`, "DELETE")).status).toBe(409); // Quelle der Verbrauchsklasse
    await call(`/segments/${seg.id}`, "DELETE");
    del = await call(`/custom-fields/${roof.body.id}`, "DELETE");
    expect(del.status).toBe(200);
    const left = await env.DB.prepare(`SELECT COUNT(*) AS n FROM contact_field_values WHERE field_id = ?`).bind(roof.body.id).first<{ n: number }>();
    expect(left?.n).toBe(0);
  });
});
