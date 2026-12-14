import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { personalize } from "../src/lib/personalize.js";
import { RecordingMailProvider } from "./helpers.js";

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

function setup() {
  const provider = new RecordingMailProvider();
  const app = createApp({ accessKeys: () => keys, mailProvider: () => provider });
  const call = async (path: string, method = "GET", body?: unknown) =>
    app.request(`/api/admin/campaigns${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, env);
  return { provider, call };
}

const HTML = `<html><body><p>Hallo {{vorname|liebe Leserin, lieber Leser}},</p><a href="{{unsubscribe_url}}">Abmelden</a></body></html>`;
const TEXT = `Hallo {{vorname|liebe Leserin, lieber Leser}},\n\nAbmelden: {{unsubscribe_url}}`;

describe("Personalisierung", () => {
  it("ersetzt Platzhalter, maskiert HTML und nutzt Ersatztexte", () => {
    expect(personalize("Hallo {{vorname}} {{ NACHNAME }}", { first_name: "Erika", last_name: "<Muster>" }, "html")).toBe("Hallo Erika &lt;Muster&gt;");
    expect(personalize("Hallo {{vorname|Kundin}}!", { first_name: "  " }, "text")).toBe("Hallo Kundin!");
    expect(personalize("{{email}} {{unsubscribe_url}} {{andere}}", { email: "a@b.de" }, "text")).toBe("a@b.de {{unsubscribe_url}} {{andere}}");
    const c = { first_name: "Max", last_name: "Muster", salutation: "male", title: "dr", street: "Weg 2", postal_code: "97631", city: "Bad Königshofen",
      plant_kwp: 9.84, plant_storage_kwh: 10, plant_commissioned: "2012-06-15", grid_operator: "Netz & Co", drive_min: 17.6 };
    expect(personalize("{{briefanrede|Hallo}}, {{briefanrede_du}}", c, "text")).toBe("Sehr geehrter Herr Dr. Muster, Lieber Max");
    expect(personalize("{{briefanrede|Sehr geehrte Damen und Herren}}", { last_name: "X" }, "text")).toBe("Sehr geehrte Damen und Herren");
    expect(personalize("{{anschrift}} · {{anlage_kwp}} · {{speicher_kwh}} · {{inbetriebnahme}} · {{eeg_ende}}", c, "text"))
      .toBe("Weg 2, 97631 Bad Königshofen · 9,84 kWp · 10 kWh · 15.06.2012 · 31.12.2032");
    expect(personalize("{{netzbetreiber}} {{fahrzeit_min}}", c, "html")).toBe("Netz &amp; Co 18 Minuten");
    expect(personalize("{{speicher_kwh|ohne Speicher}}", { plant_kwp: 5 }, "text")).toBe("ohne Speicher");
  });
});

describe("Newsletter (Admin)", () => {
  it("verlangt Anmeldung", async () => {
    const res = await createApp({ accessKeys: () => keys }).request("/api/admin/campaigns", {}, env);
    expect(res.status).toBe(401);
  });

  it("legt an, speichert, dupliziert und löscht Entwürfe", async () => {
    const { call } = setup();
    const created = await call("", "POST", { name: "Dezember-News" });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };

    const design = { version: 1, blocks: [{ id: "b1", type: "text", text: "Hallo" }] };
    expect((await call(`/${id}`, "PUT", { subject: "Neu: Förderung 2027", design, mjml: "<mjml/>", html: HTML, text: TEXT })).status).toBe(200);

    const got = (await (await call(`/${id}`)).json()) as { campaign: { subject: string; status: string }; design: unknown; html: string; brand: { primaryColor: string } };
    expect(got.campaign).toMatchObject({ subject: "Neu: Förderung 2027", status: "draft" });
    expect(got.design).toEqual(design);
    expect(got.html).toBe(HTML);
    expect(got.brand.primaryColor).toBe("#6FC724");

    // Ohne Abmeldelink wird nicht gespeichert.
    expect((await call(`/${id}`, "PUT", { html: "<p>ohne</p>", text: TEXT })).status).toBe(400);

    const dup = (await (await call(`/${id}/duplicate`, "POST", {})).json()) as { id: string };
    const copy = (await (await call(`/${dup.id}`)).json()) as { campaign: { name: string }; html: string };
    expect(copy.campaign.name).toBe("Dezember-News (Kopie)");
    expect(copy.html).toBe(HTML);

    const list = (await (await call("")).json()) as { items: { id: string }[] };
    expect(list.items.map((i) => i.id)).toEqual(expect.arrayContaining([id, dup.id]));

    expect((await call(`/${dup.id}`, "DELETE")).status).toBe(200);
    expect((await call(`/${dup.id}`)).status).toBe(404);
  });

  it("verschickt Testmails personalisiert mit Abmeldelink", async () => {
    const { call, provider } = setup();
    const { id } = (await (await call("", "POST", { name: "Test-News" })).json()) as { id: string };
    expect((await call(`/${id}/test`, "POST", {})).status).toBe(400); // noch nicht gespeichert
    await call(`/${id}`, "PUT", { subject: "Hallo {{vorname|du}}", design: { version: 1, blocks: [] }, html: HTML, text: TEXT });

    const email = `nl-test-${crypto.randomUUID()}@example.test`;
    const now = new Date().toISOString();
    await env.DB.prepare(`INSERT INTO contacts (id, email, first_name, status, created_at, updated_at) VALUES (?, ?, 'Erika', 'none', ?, ?)`)
      .bind(`c-${crypto.randomUUID()}`, email, now, now)
      .run();

    const res = await call(`/${id}/test`, "POST", { to: [email, "team@example.test"] });
    expect(res.status).toBe(200);
    const { results } = (await res.json()) as { results: { to: string; status: string }[] };
    expect(results.map((r) => r.status)).toEqual(["sent", "sent"]);

    const [first, second] = provider.sent.slice(-2);
    expect(first!.subject).toBe("[Test] Hallo Erika");
    expect(first!.html).toContain("Hallo Erika,");
    expect(first!.html).not.toContain("{{unsubscribe_url}}");
    expect(first!.html).toContain("/u/");
    expect(second!.html).toContain("Hallo liebe Leserin, lieber Leser,");

    expect((await call(`/${id}/test`, "POST", { to: ["kaputt"] })).status).toBe(400);
    expect((await call(`/${id}/test`, "POST", { to: ["a@x.de", "b@x.de", "c@x.de", "d@x.de", "e@x.de", "f@x.de"] })).status).toBe(400);
  });
});

describe("Vorschau mit echten Kontakten", () => {
  it("liefert Empfänger der Zielgruppe und zählt fehlende Angaben", async () => {
    const { call } = setup();
    const now = new Date().toISOString();
    const plz = `9${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
    const tag = crypto.randomUUID().slice(0, 8);
    for (const [first, status] of [["Anna", "subscribed"], [null, "subscribed"], ["Bernd", "none"]] as const)
      await env.DB.prepare(`INSERT INTO contacts (id, email, first_name, last_name, postal_code, plant_kwp, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(`c-${crypto.randomUUID()}`, `pv-${tag}-${first ?? "x"}@example.test`, first, `Vorschau${tag}`, plz, first === "Anna" ? 9.8 : null, status, now, now)
        .run();
    const seg = await app().request(
      "/api/admin/segments",
      { method: "POST", headers: await auth(), body: JSON.stringify({ name: `Vorschau ${tag}`, definition: { match: "all", rules: [{ field: "postal_code", op: "any", values: [plz] }] } }) },
      env,
    );
    const segId = ((await seg.json()) as { id: string }).id;
    const { id } = (await (await call("", "POST", { name: `Vorschau ${tag}` })).json()) as { id: string };
    expect((await call(`/${id}`, "PUT", { segment_id: segId })).status).toBe(200);

    const people = (await (await call(`/${id}/preview-people?q=vorschau${tag}`)).json()) as { scope: string; items: { name: string; data: { first_name: string | null; plant_kwp: number | null } }[] };
    expect(people.scope).toBe("recipients");
    expect(people.items).toHaveLength(2); // Bernd ist kein Abonnent
    expect(people.items.find((p) => p.data.first_name === "Anna")?.data.plant_kwp).toBe(9.8);
    const random = (await (await call(`/${id}/preview-people?random=1`)).json()) as { items: unknown[] };
    expect(random.items).toHaveLength(1);

    const cov = (await (await call(`/${id}/placeholder-coverage?keys=vorname,anlage_kwp,gibtsnicht`)).json()) as { total: number; missing: Record<string, number> };
    expect(cov.total).toBe(2);
    expect(cov.missing).toEqual({ vorname: 1, anlage_kwp: 1 });
  });
});

describe("Projektart-Kennzeichnung", () => {
  it("speichert nur bekannte Projektarten, auch nach dem Versand, und Duplizieren übernimmt sie", async () => {
    const { call } = setup();
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT OR REPLACE INTO crm_lookups (system, kind, external_id, name, updated_at) VALUES ('photovate', 'project_type', 'pt-pv', 'Photovoltaik', ?), ('photovate', 'project_type', 'pt-wp', 'Wärmepumpe', ?)`,
    )
      .bind(now, now)
      .run();
    const { id } = (await (await call("", "POST", { name: `Projektart ${crypto.randomUUID()}` })).json()) as { id: string };

    const empty = (await (await call(`/${id}`)).json()) as { campaign: { project_types: string[] }; projectTypes: { id: string; name: string }[] };
    expect(empty.campaign.project_types).toEqual([]);
    expect(empty.projectTypes.map((p) => p.name)).toEqual(expect.arrayContaining(["Photovoltaik", "Wärmepumpe"]));

    expect((await call(`/${id}/project-types`, "PUT", { ids: ["pt-unbekannt"] })).status).toBe(400);
    expect((await call(`/${id}/project-types`, "PUT", { ids: "pt-pv" })).status).toBe(400);
    const ok = await call(`/${id}/project-types`, "PUT", { ids: ["pt-wp", "pt-pv", "pt-pv"] });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { project_types: string[] }).project_types).toEqual(["pt-pv", "pt-wp"]);

    const list = (await (await call("")).json()) as { items: { id: string; project_types: string[] }[] };
    expect(list.items.find((i) => i.id === id)?.project_types).toEqual(["pt-pv", "pt-wp"]);

    const dup = (await (await call(`/${id}/duplicate`, "POST", {})).json()) as { id: string };
    const copy = (await (await call(`/${dup.id}`)).json()) as { campaign: { project_types: string[] } };
    expect(copy.campaign.project_types).toEqual(["pt-pv", "pt-wp"]);

    // Versendete Newsletter bleiben einordenbar.
    await env.DB.prepare(`UPDATE campaigns SET status = 'sent' WHERE id = ?`).bind(id).run();
    expect((await call(`/${id}/project-types`, "PUT", { ids: [] })).status).toBe(200);
  });
});

describe("Eigene Bausteine", () => {
  it("speichert, benennt um, verhindert Dubletten und löscht", async () => {
    const a = app();
    const call = async (path: string, method = "GET", body?: unknown) =>
      a.request(`/api/admin/saved-blocks${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, env);
    const blocks = [{ id: "x1", type: "infobox", html: "<p>Hinweis</p>", color: null, audience: { match: "all", rules: [{ field: "has_plant", op: "yes" }] } }];
    const r = await call("", "POST", { name: "  Wärmepumpen-Angebot ", blocks });
    expect(r.status).toBe(201);
    const { item } = (await r.json()) as { item: { id: string; name: string; blocks: Record<string, unknown>[] } };
    expect(item.name).toBe("Wärmepumpen-Angebot");
    expect(item.blocks[0]).not.toHaveProperty("audience");
    expect((await call("", "POST", { name: "wärmepumpen-angebot", blocks })).status).toBe(409);
    expect((await call("", "POST", { name: "Leer", blocks: [] })).status).toBe(400);
    expect((await call("", "POST", { name: "Kaputt", blocks: [{ html: "x" }] })).status).toBe(400);
    expect((await call(`/${item.id}`, "PUT", { name: "WP-Angebot" })).status).toBe(200);
    const list = (await (await call("")).json()) as { items: { id: string; name: string }[] };
    expect(list.items.find((x) => x.id === item.id)?.name).toBe("WP-Angebot");
    expect((await call(`/${item.id}`, "DELETE")).status).toBe(200);
    expect((await call(`/${item.id}`, "DELETE")).status).toBe(404);
  });
});
