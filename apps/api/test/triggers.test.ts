import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { intakeEvents, processDueRuns } from "../src/automations/engine.js";
import { intakeWebVisits, runDateTriggerTick, runSegmentTriggerTick } from "../src/automations/triggers.js";
import { saveWebVisitSettings } from "../src/web/visits.js";
import type { Env } from "../src/env.js";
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

const HTML = `<html><body><p>Hallo {{vorname|du}}</p><a href="https://shop.example/speicher">Speicher</a><p>Musterstraße 1</p><a href="{{unsubscribe_url}}">Abmelden</a></body></html>`;
const TEXT = `Hallo {{vorname|du}} Musterstraße 1 {{unsubscribe_url}}`;

function setup() {
  const provider = new RecordingMailProvider();
  const app = createApp({ accessKeys: () => keys, mailProvider: () => provider });
  const call = async (path: string, method = "GET", body?: unknown) =>
    app.request(`/api/admin${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, env as Env);
  return { provider, call };
}

async function contact(status: string, extra: Record<string, string | null> = {}) {
  const id = `trg-${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  await env.DB.prepare(`INSERT INTO contacts (id, email, first_name, status, created_at, updated_at) VALUES (?, ?, 'Erika', ?, ?, ?)`)
    .bind(id, `${id}@example.test`, status, now, now)
    .run();
  for (const [k, v] of Object.entries(extra)) await env.DB.prepare(`UPDATE contacts SET ${k} = ? WHERE id = ?`).bind(v, id).run();
  return id;
}

/** Alle anderen Automationen anhalten, damit nur die eigene reagiert. */
async function onlyThis(id: string) {
  await env.DB.prepare(`UPDATE automations SET status = 'paused' WHERE id <> ? AND status = 'active'`).bind(id).run();
}

async function setCursor(at: Date) {
  await env.DB.prepare(`INSERT INTO settings (key, value, updated_at) VALUES ('automation_cursor', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`)
    .bind(at.toISOString(), at.toISOString())
    .run();
}

async function make(call: ReturnType<typeof setup>["call"], trigger: string, cfg: Record<string, unknown>, steps: unknown[]) {
  const { id } = (await (await call("/automations", "POST", { name: `Test ${trigger}`, trigger_type: trigger })).json()) as { id: string };
  expect((await call(`/automations/${id}`, "PUT", { trigger_config: cfg, definition: { steps } })).status).toBe(200);
  return id;
}

describe("Auslöser Stichtag", () => {
  it("12 Monate vor EEG-Ende: findet die richtigen Kontakte, einmal je Tag, Bestandskunden mit Widerspruchshinweis", async () => {
    const { call, provider } = setup();
    const { id } = (await (await call("/automations", "POST", { name: "EEG endet", trigger_type: "date.reached" })).json()) as { id: string };
    const mail = (await (await call(`/automations/${id}/emails`, "POST", {})).json()) as { id: string };
    expect((await call(`/campaigns/${mail.id}`, "PUT", { subject: "Ihre EEG-Vergütung endet", html: HTML, text: TEXT, design: {} })).status).toBe(200);
    const steps = [{ id: "e1", type: "email", campaignId: mail.id, mode: "marketing", customers: true }];
    const cfg = { date: { source: "eeg_end", amount: 12, unit: "months", direction: "before" } };
    expect((await call(`/automations/${id}`, "PUT", { trigger_config: cfg, definition: { steps } })).status).toBe(200);
    expect((await call(`/automations/${id}/activate`, "POST", {})).status).toBe(200);
    // Eingeschaltet vor dem simulierten Tag (sonst hängt der Test vom echten Datum ab).
    await env.DB.prepare(`UPDATE automations SET activated_at = '2026-12-01T00:00:00.000Z' WHERE id = ?`).bind(id).run();
    await onlyThis(id);

    const sub = await contact("subscribed", { plant_commissioned: "2007-05-14" });
    const customer = await contact("none", { plant_commissioned: "2007-11-02", marketing_basis: "existing_customer" });
    const plain = await contact("none", { plant_commissioned: "2007-01-20" });
    const later = await contact("subscribed", { plant_commissioned: "2008-03-01" });

    // Vorschau: alle vier haben ein EEG-Ende; drei davon am 31.12.2026 (= 12 Monate vor 31.12.2027).
    const prev = (await (await call("/automations/trigger-preview", "POST", { type: "date.reached", config: cfg })).json()) as { preview: { total: number; next: { day: string; count: number }[] } };
    expect(prev.preview.total).toBeGreaterThanOrEqual(4);

    // 30.12.2026: noch nichts; 31.12.2026 vor 9 Uhr: nichts; ab 9 Uhr: drei Kontakte.
    expect(await runDateTriggerTick(env as Env, new Date("2026-12-30T09:00:00Z"))).toBe(0);
    expect(await runDateTriggerTick(env as Env, new Date("2026-12-31T07:00:00Z"))).toBe(0);
    const day = new Date("2026-12-31T08:30:00Z");
    expect(await runDateTriggerTick(env as Env, day)).toBeGreaterThanOrEqual(3);
    expect(await runDateTriggerTick(env as Env, new Date("2026-12-31T12:00:00Z"))).toBe(0); // nur einmal am Tag
    const evs = await env.DB.prepare(`SELECT contact_id, data FROM events WHERE type = 'date.reached' AND contact_id IN (?, ?, ?, ?)`)
      .bind(sub, customer, plain, later)
      .all<{ contact_id: string; data: string }>();
    expect(evs.results.map((e) => e.contact_id).sort()).toEqual([sub, customer, plain].sort());
    expect(JSON.parse(evs.results[0]!.data)).toMatchObject({ automationId: id, date: "2027-12-31", label: "12 Monate vor Ende der EEG-Vergütung (einmalig)" });

    await env.DB.prepare(`UPDATE events SET created_at = occurred_at WHERE type = 'date.reached' AND contact_id IN (?, ?, ?)`).bind(sub, customer, plain).run();
    await setCursor(day);
    expect(await intakeEvents(env as Env, new Date(day.getTime() + 5000))).toBe(3);
    // Doppeltes Ereignis für denselben Anlass → kein zweiter Durchlauf.
    await env.DB.prepare(`INSERT INTO events (id, type, contact_id, data, occurred_at, created_at) VALUES (?, 'date.reached', ?, ?, ?, ?)`)
      .bind(`01EVDATE${crypto.randomUUID().replace(/-/g, "").slice(0, 18).toUpperCase()}`, sub, JSON.stringify({ automationId: id, date: "2027-12-31", occurrence: "2027-12-31" }), new Date(day.getTime() + 60_000).toISOString(), new Date(day.getTime() + 60_000).toISOString())
      .run();
    expect(await intakeEvents(env as Env, new Date(day.getTime() + 70_000))).toBe(0);

    await processDueRuns(env as Env, provider, () => new Date(day.getTime() + 80_000), 20);
    const to = (cid: string) => provider.sent.filter((m) => m.to === `${cid}@example.test`);
    expect(to(sub)).toHaveLength(1);
    expect(to(sub)[0]!.html).not.toMatch(/widersprechen/i);
    expect(to(customer)).toHaveLength(1);
    expect(to(customer)[0]!.text).toMatch(/widersprechen/i);
    expect(to(customer)[0]!.html).not.toContain("/t/c/"); // Bestandskunden: ohne Messung
    expect(to(plain)).toHaveLength(0);
    const log = await env.DB.prepare(`SELECT data FROM events WHERE type = 'automation.step' AND contact_id = ?`).bind(plain).first<{ data: string }>();
    expect(JSON.parse(log!.data).note).toMatch(/weder Abonnent noch gekennzeichneter Bestandskunde/);
    await call(`/automations/${id}/pause`, "POST", {});
  });

  it("jährlich mit eigenem Datumsfeld und Zielgruppen-Filter", async () => {
    const { call } = setup();
    const field = (await (await call("/custom-fields", "POST", { label: "Wartung zuletzt", key: `wartung_${crypto.randomUUID().slice(0, 6).replace(/-/g, "")}`, type: "date" })).json()) as { id?: string; field?: { id: string } };
    const fieldId = field.field?.id ?? field.id!;
    const plz = `7${Math.floor(Math.random() * 9000 + 1000)}`;
    const seg = (await (await call("/segments", "POST", { name: `PLZ ${plz}`, definition: { version: 1, match: "all", rules: [{ field: "postal_code", op: "any", values: [plz] }] } })).json()) as { id: string };
    const id = await make(call, "date.reached", { date: { source: `cf:${fieldId}`, amount: 2, unit: "weeks", direction: "after", repeat: "yearly" }, segmentId: seg.id }, [
      { id: "n1", type: "notify", to: "team@example.test", subject: "Wartung fällig", message: "" },
    ]);
    expect((await call(`/automations/${id}/activate`, "POST", {})).status).toBe(200);
    await onlyThis(id);
    const inSeg = await contact("none", { postal_code: plz });
    const outSeg = await contact("none", { postal_code: "10115" });
    const thisYear = await contact("none", { postal_code: plz });
    for (const [c, v] of [[inSeg, "01.03.2025"], [outSeg, "2025-03-01"], [thisYear, "2026-03-01"]] as const)
      expect((await call(`/custom-fields/contacts/${c}`, "PUT", { values: { [fieldId]: v } })).status).toBe(200);

    // 01.03. + 2 Wochen = 15.03.; 2026: inSeg (1 Jahr), thisYear erst ab 2027.
    expect(await runDateTriggerTick(env as Env, new Date("2026-03-15T09:00:00Z"))).toBe(1);
    const ev = await env.DB.prepare(`SELECT contact_id, data FROM events WHERE type = 'date.reached' AND json_extract(data, '$.automationId') = ?`).bind(id).all<{ contact_id: string; data: string }>();
    expect(ev.results.map((e) => e.contact_id)).toEqual([inSeg]);
    expect(JSON.parse(ev.results[0]!.data)).toMatchObject({ date: "2025-03-01", occurrence: "2026-03-01", years: 1 });
    // Feld-Löschen sperrt: Feld wird im Auslöser verwendet.
    expect((await call(`/custom-fields/${fieldId}`, "DELETE")).status).toBe(409);
    expect((await call(`/segments/${seg.id}`, "DELETE")).status).toBe(409);
    await call(`/automations/${id}/pause`, "POST", {});
  });
});

describe("Auslöser Kommt neu in Zielgruppe", () => {
  it("erste Prüfung = Ausgangsstand, danach nur Neue; Herausfallen und Wiedereintritt", async () => {
    const { call } = setup();
    const plz = `6${Math.floor(Math.random() * 9000 + 1000)}`;
    const seg = (await (await call("/segments", "POST", { name: `Neu ${plz}`, definition: { version: 1, match: "all", rules: [{ field: "postal_code", op: "any", values: [plz] }] } })).json()) as { id: string };
    const id = await make(call, "segment.entered", { segmentId: seg.id }, [{ id: "n1", type: "notify", to: "team@example.test", subject: "Neu", message: "" }]);
    const preview = (await (await call("/automations/trigger-preview", "POST", { type: "segment.entered", config: { segmentId: seg.id } })).json()) as { preview: { total: number } };
    expect(preview.preview.total).toBe(0);
    const old = await contact("none", { postal_code: plz });
    expect((await call(`/automations/${id}/activate`, "POST", {})).status).toBe(200);
    await onlyThis(id);

    const t0 = new Date();
    expect(await runSegmentTriggerTick(env as Env, t0)).toBe(0); // Ausgangsstand
    const fresh = await contact("subscribed", { postal_code: plz });
    expect(await runSegmentTriggerTick(env as Env, new Date(t0.getTime() + 10 * 60_000))).toBe(0); // erst nach einer Stunde
    const t1 = new Date(t0.getTime() + 61 * 60_000);
    expect(await runSegmentTriggerTick(env as Env, t1)).toBe(1);
    const evs = await env.DB.prepare(`SELECT contact_id FROM events WHERE type = 'segment.entered' AND json_extract(data, '$.automationId') = ?`).bind(id).all<{ contact_id: string }>();
    expect(evs.results.map((e) => e.contact_id)).toEqual([fresh]);
    expect(old).not.toBe(fresh);

    await env.DB.prepare(`UPDATE events SET created_at = occurred_at WHERE type = 'segment.entered' AND contact_id = ?`).bind(fresh).run();
    await setCursor(t1);
    expect(await intakeEvents(env as Env, new Date(t1.getTime() + 5000))).toBe(1);
    const run = await env.DB.prepare(`SELECT context FROM automation_runs WHERE automation_id = ?`).bind(id).first<{ context: string }>();
    expect(JSON.parse(run!.context)).toMatchObject({ trigger: "segment.entered", segmentName: `Neu ${plz}` });

    // Herausfallen → aus dem Stand entfernt; Wiedereintritt = neu (Durchlauf nur mit „mehrfach“).
    await env.DB.prepare(`UPDATE contacts SET postal_code = '10115' WHERE id = ?`).bind(fresh).run();
    await runSegmentTriggerTick(env as Env, new Date(t1.getTime() + 61 * 60_000));
    const left = await env.DB.prepare(`SELECT 1 FROM automation_segment_members WHERE automation_id = ? AND contact_id = ?`).bind(id, fresh).first();
    expect(left).toBeNull();
    await call(`/automations/${id}/pause`, "POST", {});
  });
});

describe("Auslöser Klick, Feld, Website", () => {
  it("Klick in E-Mail: nur echte Klicks der gewählten Mail; Feld geändert ohne Eigen-Schleife; Website-Besuche mit Mindestanzahl", async () => {
    const { call } = setup();
    // Klick in E-Mail
    const camp = (await (await call("/campaigns", "POST", { name: "Speicher-Newsletter" })).json()) as { id: string };
    const clickAuto = await make(call, "email.clicked", { campaignIds: [camp.id] }, [{ id: "n1", type: "notify", to: "team@example.test", subject: "Klick", message: "" }]);
    expect((await call(`/automations/${clickAuto}/activate`, "POST", {})).status).toBe(200);
    // Feld geändert
    const field = (await (await call("/custom-fields", "POST", { label: "Dachart", key: `dach_${crypto.randomUUID().slice(0, 6).replace(/-/g, "")}`, type: "select", options: ["Flachdach", "Satteldach"] })).json()) as { id?: string; field?: { id: string } };
    const fieldId = field.field?.id ?? field.id!;
    const fieldAuto = await make(call, "contact.field_set", { fieldId, fieldValues: ["flachdach"] }, [{ id: "n1", type: "notify", to: "team@example.test", subject: "Flachdach", message: "" }]);
    expect((await call(`/automations/${fieldAuto}/activate`, "POST", {})).status).toBe(200);
    await env.DB.prepare(`UPDATE automations SET status = 'paused' WHERE id NOT IN (?, ?) AND status = 'active'`).bind(clickAuto, fieldAuto).run();

    const a = await contact("subscribed");
    const b = await contact("subscribed");
    const t = new Date(Date.now() + 120_000);
    const ev = (type: string, cid: string, campaignId: string | null, data: unknown, at: Date) =>
      env.DB.prepare(`INSERT INTO events (id, type, contact_id, campaign_id, data, occurred_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .bind(`01EVX${crypto.randomUUID().replace(/-/g, "").slice(0, 21).toUpperCase()}`, type, cid, campaignId, JSON.stringify(data), at.toISOString(), at.toISOString())
        .run();
    await ev("email.click", a, camp.id, { link: 0, auto: false }, t);
    await ev("email.click", b, camp.id, { link: 0, auto: true }, t); // Scanner
    await ev("email.click", a, camp.id, { link: 1, auto: false }, new Date(t.getTime() + 1000)); // zweiter Klick: kein zweiter Durchlauf
    await call(`/custom-fields/contacts/${b}`, "PUT", { values: { [fieldId]: "Flachdach" } });
    await call(`/custom-fields/contacts/${a}`, "PUT", { values: { [fieldId]: "Satteldach" } }); // anderer Wert
    await env.DB.prepare(`UPDATE events SET occurred_at = ?, created_at = ? WHERE type = 'contact.fields_set' AND contact_id IN (?, ?)`).bind(t.toISOString(), t.toISOString(), a, b).run();
    await setCursor(new Date(t.getTime() - 1000));
    expect(await intakeEvents(env as Env, new Date(t.getTime() + 30_000))).toBe(2);
    const runs = await env.DB.prepare(`SELECT automation_id, contact_id FROM automation_runs WHERE automation_id IN (?, ?) AND is_test = 0`).bind(clickAuto, fieldAuto).all<{ automation_id: string; contact_id: string }>();
    expect(runs.results.map((r) => `${r.automation_id === clickAuto ? "klick" : "feld"}:${r.contact_id}`).sort()).toEqual([`feld:${b}`, `klick:${a}`].sort());
    for (const x of [clickAuto, fieldAuto]) await call(`/automations/${x}/pause`, "POST", {});

    // Website-Besuche: ausgeschaltet → Aktivierung verweigert
    const webAuto = await make(call, "web.visit", { pages: ["waermepumpe"], minVisits: 2, withinDays: 14 }, [{ id: "n1", type: "notify", to: "team@example.test", subject: "Besuch", message: "" }]);
    await saveWebVisitSettings(env.DB, { enabled: false, serviceId: "mc-besuche", retentionDays: 180 }, "test", new Date().toISOString());
    expect((await call(`/automations/${webAuto}/activate`, "POST", {})).status).toBe(400);
    await saveWebVisitSettings(env.DB, { enabled: true, serviceId: "mc-besuche", retentionDays: 180 }, "test", new Date().toISOString());
    expect((await call(`/automations/${webAuto}/activate`, "POST", {})).status).toBe(200);
    await onlyThis(webAuto);
    const now = new Date(Date.now() + 5000);
    await env.DB.prepare(`INSERT INTO settings (key, value, updated_at) VALUES ('web_trigger_cursor', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`).bind(`${now.toISOString()}|`, now.toISOString()).run();
    const visit = (cid: string, path: string, at: Date) =>
      env.DB.prepare(`INSERT INTO web_visits (id, contact_id, host, path, created_at) VALUES (?, ?, 'mueller-systems.eu', ?, ?)`)
        .bind(`v-${crypto.randomUUID()}`, cid, path, at.toISOString())
        .run();
    await visit(a, "/waermepumpe/", new Date(now.getTime() + 1000));
    await visit(b, "/speicher/", new Date(now.getTime() + 1500));
    expect(await intakeWebVisits(env as Env, new Date(now.getTime() + 2000))).toBe(0); // erst 1 Aufruf
    await visit(a, "/waermepumpe/kosten", new Date(now.getTime() + 3000));
    expect(await intakeWebVisits(env as Env, new Date(now.getTime() + 4000))).toBe(1);
    await visit(a, "/waermepumpe/", new Date(now.getTime() + 5000));
    expect(await intakeWebVisits(env as Env, new Date(now.getTime() + 6000))).toBe(0); // je Kontakt einmal
    const r = await env.DB.prepare(`SELECT context FROM automation_runs WHERE automation_id = ?`).bind(webAuto).first<{ context: string }>();
    expect(JSON.parse(r!.context)).toMatchObject({ trigger: "web.visit", visits: 2 });
    await call(`/automations/${webAuto}/pause`, "POST", {});
  });
});
