import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { intakeEvents, processDueRuns } from "../src/automations/engine.js";
import { dueDateAfterBusinessDays, leadSummary, runCrmWriteTick } from "../src/crm/writes.js";
import type { Env } from "../src/env.js";
import { ingestLead } from "../src/leads/service.js";
import { RecordingMailProvider } from "./helpers.js";

const TENANT = "11111111-1111-4111-8111-111111111111";
const COUNTRY = "22222222-2222-4222-8222-222222222222";
const SOURCE_WEB = "33333333-3333-4333-8333-333333333333";
const EMPLOYEE = "44444444-4444-4444-8444-444444444444";

interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  body: Record<string, unknown> | null;
}

/** Nachgebautes Photovate (PostgREST): merkt sich alle Aufrufe, legt IDs an, Fehler lassen sich einstellen. */
class FakePhotovate {
  calls: Call[] = [];
  leadStatus = "open";
  failNext: Record<string, number> = {};
  failStatus = 500;
  fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const path = url.pathname.replace(/^\/rest\/v1\//, "");
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    this.calls.push({ method, path, query: url.searchParams, body });
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-token");
    const key = `${method} ${path}`;
    if (this.failNext[key]) {
      this.failNext[key]--;
      return Response.json({ code: "X", message: "kaputt" }, { status: this.failStatus });
    }
    const json = (v: unknown) => Response.json(v, { status: method === "POST" ? 201 : 200 });
    if (method === "GET" && path === "contacts") return json([{ tenant_id: TENANT }]);
    if (method === "GET" && path === "countries") return json([{ id: COUNTRY }]);
    if (method === "GET" && path === "employees") return json([{ id: EMPLOYEE, first_name: "Vera", last_name: "Vertrieb", archive: false }]);
    if (method === "GET" && path === "leads") return json([{ status: this.leadStatus, archived: false }]);
    if (method === "POST" && path === "rpc/generate_task_number") return json("TI-2026-000123");
    if (method === "POST") return json([{ id: crypto.randomUUID() }]);
    if (method === "PATCH" && path === "contacts") return json([{ id: url.searchParams.get("id")!.slice(3), newsletter: body?.newsletter }]);
    if (method === "DELETE") return new Response(null, { status: 204 });
    return json([]);
  };
  posts(path: string) {
    return this.calls.filter((c) => c.method === "POST" && c.path === path);
  }
}

const e = () => ({ ...(env as unknown as Env), PHOTOVATE_API_TOKEN: "test-token" }) as Env;

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey as CryptoKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
});
beforeEach(async () => {
  await env.DB.prepare(`DELETE FROM settings WHERE key IN ('crm_write', 'crm_write_cursor', 'crm_write_leads_since', 'crm_write_meta', 'automation_cursor')`).run();
  await env.DB.prepare(`UPDATE crm_writes SET status = 'cancelled' WHERE status = 'pending'`).run();
  await env.DB.prepare(`UPDATE automations SET status = 'paused'`).run();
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

function setup(pv = new FakePhotovate()) {
  const app = createApp({ accessKeys: () => keys, mailProvider: () => new RecordingMailProvider(), crmFetch: pv.fetch });
  const call = async (path: string, method = "GET", body?: unknown) =>
    app.request(`/api/admin${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, e());
  return { pv, call };
}

async function settings(value: unknown) {
  const now = new Date().toISOString();
  await env.DB.prepare(`INSERT INTO settings (key, value, updated_at) VALUES ('crm_write', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
    .bind(JSON.stringify(value), now)
    .run();
}

const uid = () => crypto.randomUUID().slice(0, 10);

async function lead(extra: { email?: string | null; phone?: string; isTest?: boolean } = {}) {
  const email = extra.email === undefined ? `lead-${uid()}@example.test` : extra.email;
  const r = await ingestLead(
    env.DB,
    {
      source: "landingpage",
      externalLeadId: `ext-${uid()}`,
      formName: "Anfrage",
      isTest: extra.isTest ?? false,
      contact: { email, phone: extra.phone ?? null, firstName: "Lena", lastName: "Licht", postalCode: "97631", city: "Bad Königshofen", street: "Am Markt 1" },
      rawPayload: { message: "Bitte Angebot für 10 kWp", interests: ["Photovoltaik", "Stromspeicher"] },
      utm: { utm_source: "google", utm_medium: "cpc" },
    },
    new Date().toISOString(),
  );
  if (r.status !== "stored") throw new Error("Anfrage nicht gespeichert");
  return r;
}

async function pvContact(status: string, flag: 0 | 1) {
  const id = `pvw-${uid()}`;
  const pvId = crypto.randomUUID();
  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO contacts (id, email, first_name, status, photovate_id, crm_newsletter_flag, created_at, updated_at) VALUES (?, ?, 'Paul', ?, ?, ?, ?, ?)`,
  )
    .bind(id, `${id}@example.test`, status, pvId, flag, now, now)
    .run();
  return { id, pvId };
}

const tick = (pv: FakePhotovate, now = new Date(Date.now() + 2000)) => runCrmWriteTick(e(), { fetch: pv.fetch, now });

describe("Schreiben nach Photovate", () => {
  it("schreibt nichts, solange alles ausgeschaltet ist", async () => {
    const pv = new FakePhotovate();
    await lead();
    await pvContact("subscribed", 0);
    expect(await tick(pv)).toEqual({ queued: 0, processed: 0 });
    expect(pv.calls).toHaveLength(0);
  });

  it("legt neue Anfragen als Photovate-Lead an (Person, Anschrift, Lead, Notiz) – nur neue ab dem Einschalten", async () => {
    const pv = new FakePhotovate();
    const { call } = setup(pv);
    const old = await lead(); // vor dem Einschalten → wird nicht nachgeholt
    const put = await call("/crm-write/settings", "PUT", { leads: { enabled: true, sources: { landingpage: SOURCE_WEB, google_ads: "kaputt" } } });
    expect(((await put.json()) as { settings: { leads: { sources: Record<string, string> } } }).settings.leads.sources).toEqual({ landingpage: SOURCE_WEB });
    await new Promise((r) => setTimeout(r, 5));
    const fresh = await lead({ email: null, phone: "+499761123" });
    await tick(pv, new Date(Date.now() + 70_000));

    expect(pv.posts("persons")).toHaveLength(1);
    expect(pv.posts("persons")[0]!.body).toEqual({ tenant_id: TENANT, first_name: "Lena", last_name: "Licht" });
    expect(pv.posts("addresses")[0]!.body).toMatchObject({ street: "Am Markt 1", postal_code: "97631", city: "Bad Königshofen", country_id: COUNTRY });
    const leadBody = pv.posts("leads")[0]!.body!;
    expect(leadBody).toMatchObject({ tenant_id: TENANT, email: "", phone_number: "+499761123", source_id: SOURCE_WEB, status: "open" });
    expect(String(leadBody.source_info)).toMatch(/^MC: Website · Anfrage/);
    const note = pv.posts("notes")[0]!.body!;
    expect(note.record_table_name).toBe("leads");
    expect(String(note.note)).toMatch(/Bitte Angebot für 10 kWp/);
    expect(String(note.note)).toMatch(/Interesse: Photovoltaik, Stromspeicher/);
    expect(pv.posts("persons")[0]!.query.get("select")).toBe("id");

    const rows = await env.DB.prepare(`SELECT id, crm_lead_id, status FROM leads WHERE id IN (?, ?)`).bind(old.leadId, fresh.leadId).all<{ id: string; crm_lead_id: string | null; status: string }>();
    const byId = Object.fromEntries(rows.results.map((r) => [r.id, r]));
    expect(byId[fresh.leadId]!.crm_lead_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(byId[fresh.leadId]!.status).toBe("synced");
    expect(byId[old.leadId]!.crm_lead_id).toBeNull();

    // Zweite Anfrage desselben Kontakts → Notiz am offenen Photovate-Lead, kein zweiter Lead.
    pv.calls = [];
    await ingestLead(
      env.DB,
      { source: "landingpage", externalLeadId: `ext-${uid()}`, isTest: false, contact: { phone: "+499761123" }, rawPayload: { message: "Noch eine Frage" } },
      new Date(Date.now() + 80_000).toISOString(),
    );
    await tick(pv, new Date(Date.now() + 90_000));
    expect(pv.posts("leads")).toHaveLength(0);
    expect(pv.posts("notes")).toHaveLength(1);
    expect(pv.posts("notes")[0]!.body).toMatchObject({ record_table_name: "leads", record_id: byId[fresh.leadId]!.crm_lead_id });
  });

  it("Bestandskontakt: Notiz am Photovate-Kontakt statt neuem Lead; Test-Anfragen nie", async () => {
    const pv = new FakePhotovate();
    const { call } = setup(pv);
    const { id, pvId } = await pvContact("none", 0);
    const email = `${id}@example.test`;
    const r = await lead({ email });
    expect(r.contactId).toBe(id);
    const res = await call(`/crm-write/leads/${r.leadId}`, "POST", {});
    expect(res.status).toBe(400); // ohne Bestätigung
    const ok = (await (await call(`/crm-write/leads/${r.leadId}`, "POST", { confirm: true })).json()) as { write: { status: string; last_error: string } };
    expect(ok.write.status).toBe("done");
    expect(ok.write.last_error).toMatch(/Notiz am Kontakt/);
    expect(pv.posts("persons")).toHaveLength(0);
    expect(pv.posts("notes")[0]!.body).toMatchObject({ record_table_name: "contacts", record_id: pvId });

    const t = await lead({ isTest: true });
    expect((await call(`/crm-write/leads/${t.leadId}`, "POST", { confirm: true })).status).toBe(400);
  });

  it("macht nach einem Fehler beim Lead weiter, ohne die Person doppelt anzulegen; endgültiger Fehler räumt auf", async () => {
    const pv = new FakePhotovate();
    const { call } = setup(pv);
    const r = await lead();
    pv.failNext["POST leads"] = 1;
    const first = (await (await call(`/crm-write/leads/${r.leadId}`, "POST", { confirm: true })).json()) as { write: { id: string; status: string; result: string } };
    expect(first.write.status).toBe("pending"); // 500 → später erneut
    expect(JSON.parse(first.write.result)).toHaveProperty("personId");
    const again = (await (await call(`/crm-write/leads/${r.leadId}`, "POST", { confirm: true })).json()) as { write: { status: string } };
    expect(again.write.status).toBe("done");
    expect(pv.posts("persons")).toHaveLength(1);
    expect(pv.posts("leads")).toHaveLength(2);

    // 400 = endgültig: halb angelegte Person/Anschrift werden gelöscht.
    const pv2 = new FakePhotovate();
    pv2.failStatus = 400;
    pv2.failNext["POST leads"] = 1;
    const s2 = setup(pv2);
    const r2 = await lead();
    const failed = (await (await s2.call(`/crm-write/leads/${r2.leadId}`, "POST", { confirm: true })).json()) as { write: { id: string; status: string; last_error: string } };
    expect(failed.write.status).toBe("failed");
    expect(failed.write.last_error).toMatch(/HTTP 400/);
    expect(pv2.calls.filter((c) => c.method === "DELETE").map((c) => c.path).sort()).toEqual(["addresses", "persons"]);
    const retried = (await (await s2.call(`/crm-write/writes/${failed.write.id}/retry`, "POST", {})).json()) as { write: { status: string } };
    expect(retried.write.status).toBe("done");
  });

  it("gleicht den Newsletter-Haken an (setzen, entfernen, Einwilligung fehlt → nichts)", async () => {
    const pv = new FakePhotovate();
    const sub = await pvContact("subscribed", 0);
    const unsub = await pvContact("unsubscribed", 1);
    const none = await pvContact("none", 1); // nur Hinweis – bleibt
    await settings({ newsletter: { enabled: true } });
    for (let i = 0; i < 20; i++) await tick(pv);
    const patches = pv.calls.filter((c) => c.method === "PATCH");
    const byId = (pvId: string) => patches.find((p) => p.query.get("id") === `eq.${pvId}`)?.body;
    expect(byId(sub.pvId)).toEqual({ newsletter: true });
    expect(byId(unsub.pvId)).toEqual({ newsletter: false });
    expect(byId(none.pvId)).toBeUndefined();
    const flags = await env.DB.prepare(`SELECT id, crm_newsletter_flag AS f FROM contacts WHERE id IN (?, ?)`).bind(sub.id, unsub.id).all<{ id: string; f: number }>();
    expect(Object.fromEntries(flags.results.map((r) => [r.id, r.f]))).toEqual({ [sub.id]: 1, [unsub.id]: 0 });
    // danach nichts mehr fällig
    const before = pv.calls.length;
    await tick(pv);
    expect(pv.calls.filter((c, i) => i >= before && c.method === "PATCH" && [sub.pvId, unsub.pvId].includes(c.query.get("id")!.slice(3)))).toHaveLength(0);
  });

  it("legt Notiz und Aufgabe aus dem Kontakt an (Mitarbeiter, Fälligkeit, Aufgabennummer)", async () => {
    const pv = new FakePhotovate();
    const { call } = setup(pv);
    const { id, pvId } = await pvContact("subscribed", 1);
    expect(((await (await call("/crm-write/employees")).json()) as { employees: unknown[] }).employees).toEqual([{ id: EMPLOYEE, name: "Vera Vertrieb" }]);
    const note = (await (await call(`/crm-write/contacts/${id}/note`, "POST", { confirm: true, text: "Rückruf erwünscht" })).json()) as { write: { status: string } };
    expect(note.write.status).toBe("done");
    expect(pv.posts("notes")[0]!.body).toMatchObject({ tenant_id: TENANT, record_table_name: "contacts", record_id: pvId });
    expect(String(pv.posts("notes")[0]!.body!.note)).toMatch(/^Rückruf erwünscht\n\n– team@example.test/);

    const task = (await (await call(`/crm-write/contacts/${id}/task`, "POST", { confirm: true, title: "Angebot nachfassen", dueDays: 2, priority: "high", assignedTo: EMPLOYEE })).json()) as {
      write: { status: string; last_error: string };
    };
    expect(task.write.status).toBe("done");
    expect(task.write.last_error).toBe("Aufgabe TI-2026-000123 angelegt");
    const body = pv.posts("tasks")[0]!.body!;
    expect(body).toMatchObject({ tenant_id: TENANT, task_number: "TI-2026-000123", task_type: "manual", title: "Angebot nachfassen", priority: "high", status: "open", is_decision: false, assigned_to: EMPLOYEE });
    expect(String(body.description)).toMatch(/Kontakt: Paul/);
    expect(pv.posts("rpc/generate_task_number")[0]!.body).toEqual({ p_tenant_id: TENANT });

    const info = (await (await call(`/crm-write/contacts/${id}`)).json()) as { target: string; writes: unknown[] };
    expect(info.target).toBe("contact");
    expect(info.writes).toHaveLength(2);
  });

  it("berechnet Fälligkeiten in Werktagen", () => {
    expect(dueDateAfterBusinessDays(1, new Date("2026-12-18T10:00:00Z"))).toBe("2026-12-21T16:00:00.000Z"); // Fr → Mo
    expect(dueDateAfterBusinessDays(0, new Date("2026-12-19T10:00:00Z"))).toBe("2026-12-21T16:00:00.000Z"); // Sa → Mo
    expect(dueDateAfterBusinessDays(2, new Date("2026-12-14T10:00:00Z"))).toBe("2026-12-16T16:00:00.000Z");
    expect(dueDateAfterBusinessDays(1, new Date("2027-06-14T10:00:00Z"))).toBe("2027-06-15T15:00:00.000Z"); // Sommerzeit: 17 Uhr = 15 Uhr UTC
    expect(dueDateAfterBusinessDays(0, new Date("2026-12-14T23:30:00Z"))).toBe("2026-12-15T16:00:00.000Z"); // nach Mitternacht dt. Zeit = neuer Tag
    const text = leadSummary(
      { source: "google_ads", form_name: "PV", campaign_name: "Winter", click_id_type: "gclid", utm: "{}", raw_payload: JSON.stringify({ answers: { "Dachfläche": "60 m²" } }), received_at: "2026-12-14T09:00:00Z", contact_data: "{}" },
      "Kopf",
    );
    expect(text).toMatch(/Herkunft: Google Ads – PV/);
    expect(text).toMatch(/Dachfläche: 60 m²/);
  });

  it("Automationsschritte: vormerken nur wenn eingeschaltet, Testlauf schreibt nie", async () => {
    const pv = new FakePhotovate();
    const { call } = setup(pv);
    const { id: automationId } = (await (await call("/automations", "POST", { name: "Photovate-Strecke", trigger_type: "lead.received" })).json()) as { id: string };
    const steps = [
      { id: "cn", type: "crm_note", text: "Automatisch: {{vorname}} hat angefragt", details: true },
      { id: "ct", type: "crm_task", title: "Anrufen: {{vorname}}", description: "Bitte heute", dueDays: 1, priority: "high", assignedTo: EMPLOYEE, details: false },
    ];
    expect((await call(`/automations/${automationId}`, "PUT", { definition: { steps } })).status).toBe(200);
    expect((await call(`/automations/${automationId}/activate`, "POST", {})).status).toBe(200);

    // Testlauf: nichts vorgemerkt
    const before = await env.DB.prepare(`SELECT COUNT(*) AS n FROM crm_writes`).first<{ n: number }>();
    const { pvId } = await pvContact("none", 0);
    const testRes = await call(`/automations/${automationId}/test`, "POST", { email: (await env.DB.prepare(`SELECT email FROM contacts WHERE photovate_id = ?`).bind(pvId).first<{ email: string }>())!.email });
    expect(testRes.status).toBeLessThan(300);
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM crm_writes`).first<{ n: number }>())!.n).toBe(before!.n);

    // Echter Durchlauf mit ausgeschalteten Notizen, aber eingeschalteten Aufgaben.
    await settings({ tasks: { enabled: true } });
    const t0 = new Date(Date.now() + 1000);
    const r = await lead();
    await env.DB.prepare(`UPDATE events SET occurred_at = ?, created_at = ? WHERE type = 'lead.received' AND json_extract(data, '$.leadId') = ?`)
      .bind(t0.toISOString(), t0.toISOString(), r.leadId)
      .run();
    await intakeEvents(e(), new Date(t0.getTime() + 5000));
    await processDueRuns(e(), new RecordingMailProvider(), () => new Date(t0.getTime() + 10_000), 20);
    const writes = await env.DB.prepare(`SELECT kind, payload, created_by FROM crm_writes WHERE automation_run_id IS NOT NULL AND contact_id = ?`).bind(r.contactId).all<{ kind: string; payload: string; created_by: string }>();
    expect(writes.results.map((w) => w.kind)).toEqual(["task"]);
    const payload = JSON.parse(writes.results[0]!.payload) as Record<string, unknown>;
    expect(payload).toMatchObject({ title: "Anrufen: Lena", priority: "high", assignedTo: EMPLOYEE });
    expect(String(payload.description)).toMatch(/^Bitte heute\n\n– Automation „Photovate-Strecke“/);
    const log = await env.DB.prepare(`SELECT json_extract(data, '$.note') AS note FROM events WHERE type = 'automation.step' AND contact_id = ? AND json_extract(data, '$.stepType') = 'crm_note'`)
      .bind(r.contactId)
      .first<{ note: string }>();
    expect(log!.note).toMatch(/ausgeschaltet/);

    // Takt überträgt; Kontakt ohne Photovate → Aufgabe geht trotzdem (hängt nicht am Kontakt).
    await tick(pv, new Date(t0.getTime() + 20_000));
    const done = await env.DB.prepare(`SELECT status FROM crm_writes WHERE automation_run_id IS NOT NULL AND contact_id = ?`).bind(r.contactId).first<{ status: string }>();
    expect(done!.status).toBe("done");
    expect(pv.posts("tasks").some((t) => t.body!.title === "Anrufen: Lena")).toBe(true);
    const taskCount = pv.posts("tasks").length;

    // Bereich nachträglich aus → vorgemerkte Automatik-Vorgänge werden übersprungen.
    await env.DB.prepare(
      `INSERT INTO crm_writes (id, kind, contact_id, payload, status, next_attempt_at, created_by, created_at, updated_at) VALUES (?, 'task', ?, '{"title":"x"}', 'pending', ?, 'auto', ?, ?)`,
    )
      .bind(`w-${uid()}`, r.contactId, t0.toISOString(), t0.toISOString(), t0.toISOString())
      .run();
    await settings({});
    await tick(pv, new Date(t0.getTime() + 30_000));
    expect(pv.posts("tasks")).toHaveLength(taskCount);
    const skipped = await env.DB.prepare(`SELECT status, last_error FROM crm_writes WHERE contact_id = ? AND payload = '{"title":"x"}'`).bind(r.contactId).first<{ status: string; last_error: string }>();
    expect(skipped).toEqual({ status: "skipped", last_error: "Bereich inzwischen ausgeschaltet" });
  });
});
