import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { buildFlow, nextBusinessTime, normalizeDefinition } from "@pv/shared";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { intakeEvents, processDueRuns } from "../src/automations/engine.js";
import { monthDaysFor, runAnniversaryTick } from "../src/automations/anniversaries.js";
import type { Env } from "../src/env.js";
import { RecordingMailProvider } from "./helpers.js";

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey as CryptoKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
});
beforeEach(async () => {
  await env.DB.prepare(`DELETE FROM settings WHERE key = 'automation_cursor'`).run();
  await env.DB.prepare(`UPDATE automations SET status = 'paused'`).run(); // andere Tests stören nicht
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

const HTML = `<html><body><p>Hallo {{vorname|du}}</p><a href="https://shop.example/wp">Mehr</a><p>Musterstraße 1</p><a href="{{unsubscribe_url}}">Abmelden</a></body></html>`;
const TEXT = `Hallo {{vorname|du}} Musterstraße 1 {{unsubscribe_url}}`;

function setup() {
  const provider = new RecordingMailProvider();
  const app = createApp({ accessKeys: () => keys, mailProvider: () => provider });
  const call = async (path: string, method = "GET", body?: unknown) =>
    app.request(`/api/admin${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, env as Env);
  return { provider, call };
}

async function contact(status: string) {
  const id = `auto-${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  await env.DB.prepare(`INSERT INTO contacts (id, email, first_name, status, created_at, updated_at) VALUES (?, ?, 'Anna', ?, ?, ?)`)
    .bind(id, `${id}@example.test`, status, now, now)
    .run();
  return id;
}

async function leadEvent(contactId: string, at: Date, source = "landingpage", extra: Record<string, unknown> = {}) {
  const iso = at.toISOString();
  const id = `01EV${crypto.randomUUID().replace(/-/g, "").slice(0, 22).toUpperCase()}`;
  await env.DB.prepare(`INSERT INTO events (id, type, contact_id, data, occurred_at, created_at) VALUES (?, 'lead.received', ?, ?, ?, ?)`)
    .bind(id, contactId, JSON.stringify({ leadId: null, source, isTest: false, ...extra }), iso, iso)
    .run();
}

async function build(call: ReturnType<typeof setup>["call"], trigger = "lead.received") {
  await call("/tags", "POST", { name: "Strecke Anfrage durchlaufen" });
  const { id } = (await (await call("/automations", "POST", { name: "Anfrage-Strecke", trigger_type: trigger })).json()) as { id: string };
  const mail = (await (await call(`/automations/${id}/emails`, "POST", {})).json()) as { id: string };
  const steps = [
    { id: "n1", type: "notify", to: "vertrieb@example.test", subject: "Neue Anfrage von {{vorname}}", message: "Bitte melden." },
    { id: "w1", type: "wait", amount: 2, unit: "days", businessHours: true },
    { id: "e1", type: "email", campaignId: mail.id, mode: "marketing" },
    { id: "t1", type: "tag", action: "add", tag: "Strecke Anfrage durchlaufen" },
  ];
  expect((await call(`/automations/${id}`, "PUT", { trigger_config: { sources: ["landingpage"] }, definition: { steps } })).status).toBe(200);
  return { id, mailId: mail.id };
}

describe("Automationen", () => {
  it("prüft vor dem Aktivieren, nimmt passende Anfragen auf und arbeitet die Schritte ab", async () => {
    const { call, provider } = setup();
    const { id, mailId } = await build(call);

    const notReady = await call(`/automations/${id}/activate`, "POST", {});
    expect(notReady.status).toBe(400);
    expect(((await notReady.json()) as { problems: string[] }).problems.join(" ")).toMatch(/nicht gestaltet/);

    expect((await call(`/campaigns/${mailId}`, "PUT", { subject: "Danke, {{vorname}}", html: HTML, text: TEXT, design: {} })).status).toBe(200);
    // Automations-Mails erscheinen nicht in der Newsletter-Liste und lassen sich nicht als Newsletter versenden.
    const list = (await (await call(`/campaigns`)).json()) as { items: { id: string }[] };
    expect(list.items.some((i) => i.id === mailId)).toBe(false);
    expect((await call(`/campaigns/${mailId}/send`, "POST", {})).status).toBe(409);
    expect((await call(`/automations/${id}/activate`, "POST", {})).status).toBe(200);
    expect((await call(`/automations/${id}`, "PUT", { name: "x" })).status).toBe(409); // erst pausieren

    const t0 = new Date(Date.now() + 1000);
    const sub = await contact("subscribed");
    const none = await contact("none");
    const meta = await contact("subscribed");
    await leadEvent(sub, t0);
    await leadEvent(none, t0);
    await leadEvent(meta, t0, "meta_ads"); // andere Quelle → nicht aufgenommen
    await leadEvent(sub, t0); // zweite Anfrage desselben Kontakts → kein zweiter Durchlauf
    expect(await intakeEvents(env as Env, new Date(t0.getTime() + 5000))).toBe(2);
    expect(await intakeEvents(env as Env, new Date(t0.getTime() + 65000))).toBe(0); // erneutes Lesen: nichts doppelt

    // Schritt 1 (Benachrichtigung) + Warten
    const t1 = new Date(t0.getTime() + 70_000);
    await processDueRuns(env as Env, provider, () => t1, 20);
    const notes = provider.sent.filter((m) => m.to === "vertrieb@example.test");
    expect(notes).toHaveLength(2);
    expect(notes[0]!.subject).toBe("Neue Anfrage von Anna");
    const waiting = await env.DB.prepare(`SELECT contact_id, status, current_step, next_run_at FROM automation_runs WHERE automation_id = ? ORDER BY contact_id`)
      .bind(id)
      .all<{ status: string; current_step: string; next_run_at: string }>();
    expect(waiting.results.every((r) => r.status === "waiting" && r.current_step === "e1")).toBe(true);
    expect(waiting.results[0]!.next_run_at).toBe(nextBusinessTime(new Date(t1.getTime() + 2 * 86_400_000)).toISOString());

    // Nach der Wartezeit: E-Mail nur an den Abonnenten, Merkmal für beide, dann abgeschlossen.
    const t2 = new Date(Date.parse(waiting.results[0]!.next_run_at) + 1000);
    await processDueRuns(env as Env, provider, () => t2, 20);
    const mails = provider.sent.filter((m) => m.subject === "Danke, Anna");
    expect(mails.map((m) => m.to)).toEqual([`${sub}@example.test`]);
    expect(mails[0]!.html).toMatch(/\/t\/o\//); // Messung bei Werbe-Mail an Abonnenten
    const done = await env.DB.prepare(`SELECT status FROM automation_runs WHERE automation_id = ?`).bind(id).all<{ status: string }>();
    expect(done.results.map((r) => r.status)).toEqual(["completed", "completed"]);
    const tagged = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE t.name = 'Strecke Anfrage durchlaufen' AND ct.contact_id IN (?, ?)`,
    )
      .bind(sub, none)
      .first<{ n: number }>();
    expect(tagged?.n).toBe(2);

    const detail = (await (await call(`/automations/${id}`)).json()) as { runCounts: Record<string, number>; emails: { reached: number }[] };
    expect(detail.runCounts.completed).toBe(2);
    expect(detail.emails[0]!.reached).toBe(1);
    const log = (await (await call(`/automations/${id}/runs`)).json()) as { items: { id: string }[] };
    const steps = (await (await call(`/automations/${id}/runs/${log.items[0]!.id}/log`)).json()) as { items: { type: string }[] };
    expect(steps.items.map((s) => s.type)).toContain("automation.completed");
  });

  it("stoppt bei Abmeldung, ignoriert alte Ereignisse und Test-Leads", async () => {
    const { call, provider } = setup();
    const { id, mailId } = await build(call);
    await call(`/campaigns/${mailId}`, "PUT", { subject: "Hallo", html: HTML, text: TEXT, design: {} });
    const old = await contact("subscribed");
    await leadEvent(old, new Date(Date.now() - 30_000)); // vor dem Aktivieren
    expect((await call(`/automations/${id}/activate`, "POST", {})).status).toBe(200);
    const t0 = new Date(Date.now() + 120_000); // außerhalb des Lesefensters früherer Tests
    const k = await contact("subscribed");
    const testLead = await contact("subscribed");
    await leadEvent(k, t0);
    await leadEvent(testLead, t0, "landingpage", { isTest: true });
    expect(await intakeEvents(env as Env, new Date(t0.getTime() + 5000))).toBe(1);
    await env.DB.prepare(`UPDATE contacts SET status = 'unsubscribed' WHERE id = ?`).bind(k).run();
    await processDueRuns(env as Env, provider, () => new Date(t0.getTime() + 10_000), 20);
    const run = await env.DB.prepare(`SELECT status, error FROM automation_runs WHERE automation_id = ?`).bind(id).first<{ status: string; error: string }>();
    expect(run).toMatchObject({ status: "cancelled", error: "Kontakt abgemeldet" });
    expect(provider.sent).toHaveLength(0);
  });

  it("Testlauf überspringt Wartezeiten; „Antwort auf Anfrage“ nur bei Anfragen", async () => {
    const { call, provider } = setup();
    const { id, mailId } = await build(call);
    await call(`/campaigns/${mailId}`, "PUT", { subject: "Eingang bestätigt", html: HTML, text: TEXT, design: {} });
    const k = await contact("none");
    const def = (await (await call(`/automations/${id}`)).json()) as { definition: { steps: { id: string; type: string; mode?: string }[] } };
    const steps = def.definition.steps.map((s) => (s.type === "email" ? { ...s, mode: "lead_reply" } : s));
    expect((await call(`/automations/${id}`, "PUT", { definition: { steps } })).status).toBe(200);

    const r = (await (await call(`/automations/${id}/test`, "POST", { email: `${k}@example.test` })).json()) as { status: string; log: { type: string; data: { note?: string } }[] };
    expect(r.status).toBe("completed");
    expect(r.log.some((l) => l.data.note === "Testlauf: Wartezeit übersprungen")).toBe(true);
    // Antwort auf Anfrage geht auch ohne Newsletter-Einwilligung raus – ohne Messung.
    const reply = provider.sent.find((m) => m.to === `${k}@example.test`)!;
    expect(reply.subject).toBe("Eingang bestätigt");
    expect(reply.html).not.toMatch(/\/t\/o\//);
    // Testläufe zählen nicht als echte Durchläufe (Kontakt kann später echt starten).
    const counts = (await (await call(`/automations/${id}`)).json()) as { runCounts: Record<string, number> };
    expect(counts.runCounts.completed ?? 0).toBe(0);

    // Bei „Anmeldung bestätigt“ ist die Antwort-Mail nicht erlaubt.
    expect((await call(`/automations/${id}`, "PUT", { trigger_type: "contact.subscribed" })).status).toBe(200);
    const blocked = await call(`/automations/${id}/activate`, "POST", {});
    expect(blocked.status).toBe(400);
    expect(JSON.stringify(await blocked.json())).toMatch(/nur beim Auslöser/);

    // Löschen ohne echte Durchläufe entfernt auch die Mail.
    expect(((await (await call(`/automations/${id}`, "DELETE")).json()) as { archived: boolean }).archived).toBe(false);
    expect(await env.DB.prepare(`SELECT 1 FROM campaigns WHERE id = ?`).bind(mailId).first()).toBeNull();
  });
});

describe("Geschäftszeiten", () => {
  it("verzweigt nach Bedingungen (Ja/Nein), läuft danach gemeinsam weiter und kann beenden", async () => {
    const { call } = setup();
    const { id } = (await (await call("/automations", "POST", { name: "Verzweigung", trigger_type: "lead.received" })).json()) as { id: string };
    const nl = (await (await call("/campaigns", "POST", { name: "NL für Bedingung" })).json()) as { id: string };
    const tag = (t: string) => ({ id: `t-${t}`, type: "tag", action: "add", tag: t });
    for (const t of ["Heiß", "Lauwarm", "Kein Abo", "Danach"]) await call("/tags", "POST", { name: t });
    const steps = [
      {
        id: "c1",
        type: "condition",
        match: "all",
        rules: [{ field: "subscribed", op: "yes", values: [] }],
        yes: [
          {
            id: "c2",
            type: "condition",
            match: "any",
            rules: [{ field: "email_clicked", op: "any", values: [nl.id] }, { field: "postal_code", op: "any", values: ["976"] }],
            yes: [tag("Heiß")],
            no: [tag("Lauwarm")],
          },
        ],
        no: [tag("Kein Abo"), { id: "x", type: "end" }, tag("nie")],
      },
      tag("Danach"),
    ];
    expect((await call(`/automations/${id}`, "PUT", { definition: { steps } })).status).toBe(200);
    const saved = (await (await call(`/automations/${id}`)).json()) as { definition: { steps: { no?: unknown[] }[] } };
    expect(saved.definition.steps[0]!.no).toHaveLength(2); // nach „beenden“ fällt der Rest des Zweigs weg

    const tagsOf = async (cid: string) =>
      (
        await env.DB.prepare(`SELECT t.name FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.contact_id = ? ORDER BY t.name`)
          .bind(cid)
          .all<{ name: string }>()
      ).results.map((r) => r.name);
    const run = async (cid: string) => {
      const r = await call(`/automations/${id}/test`, "POST", { email: `${cid}@example.test` });
      expect(r.status).toBe(200);
      return (await r.json()) as { status: string; log: { data: { note?: string } }[] };
    };

    const hot = await contact("subscribed");
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO messages (id, channel, kind, contact_id, campaign_id, address, status, clicked_at, created_at, updated_at) VALUES (?, 'email', 'campaign', ?, ?, ?, 'sent', ?, ?, ?)`,
    )
      .bind(`m-${hot}`, hot, nl.id, `${hot}@example.test`, now, now, now)
      .run();
    expect((await run(hot)).status).toBe("completed");
    expect(await tagsOf(hot)).toEqual(["Danach", "Heiß"]);

    const warm = await contact("subscribed");
    await run(warm);
    expect(await tagsOf(warm)).toEqual(["Danach", "Lauwarm"]);
    await env.DB.prepare(`UPDATE contacts SET postal_code = '97631' WHERE id = ?`).bind(warm).run();
    await env.DB.prepare(`DELETE FROM contact_tags WHERE contact_id = ?`).bind(warm).run();
    await run(warm);
    expect(await tagsOf(warm)).toEqual(["Danach", "Heiß"]); // PLZ passt → „mindestens eine“ erfüllt

    const cold = await contact("none");
    const res = await run(cold);
    expect(res.status).toBe("completed");
    expect(await tagsOf(cold)).toEqual(["Kein Abo"]); // beendet: kein „Danach“
    expect(res.log.some((l) => /Nein-Zweig/.test(l.data.note ?? ""))).toBe(true);

    // Ohne Regel lässt sich nicht aktivieren
    const empty = normalizeDefinition({ steps: [{ id: "c", type: "condition", rules: [{ field: "email_clicked", op: "any", values: [] }], yes: [tag("a")], no: [] }] });
    expect((empty.steps[0] as { rules: unknown[] }).rules).toHaveLength(0);
    const flow = buildFlow(empty.steps);
    expect(flow.get("c")).toMatchObject({ yes: "t-a", no: null, next: null, label: "1" });
    expect(flow.get("t-a")).toMatchObject({ label: "1 Ja › 1", next: null });
  });

  it("startet bei Photovate-Projektstatus (Filter Status/Projektart, je Projekt einmal) und nennt das Projekt", async () => {
    const { call, provider } = setup();
    const now = new Date().toISOString();
    const u = crypto.randomUUID().slice(0, 8);
    const [stOffer, stOrder, ptPv, ptHp] = [`st-o-${u}`, `st-a-${u}`, `pt-pv-${u}`, `pt-wp-${u}`];
    for (const [kind, id, name] of [
      ["deal_status", stOffer, "Angebot verschickt"],
      ["deal_status", stOrder, "Auftrag"],
      ["project_type", ptPv, "Photovoltaik"],
      ["project_type", ptHp, "Wärmepumpe"],
    ] as const) {
      await env.DB.prepare(`INSERT INTO crm_lookups (system, kind, external_id, name, updated_at) VALUES ('photovate', ?, ?, ?, ?)`).bind(kind, id, name, now).run();
    }
    const kunde = await contact("none");
    const deal = async (pt: string, status: string) => {
      const id = `deal-${crypto.randomUUID().slice(0, 12)}`;
      await env.DB.prepare(
        `INSERT INTO crm_deals (id, photovate_id, photovate_contact_id, contact_id, deal_number, status_id, previous_status_id, project_type_id, amount, created_at, updated_at)
         VALUES (?, ?, 'pv-c', ?, ?, ?, ?, ?, 12345.5, ?, ?)`,
      )
        .bind(id, `pv-${id}`, kunde, `P-${id.slice(-4)}`, status, stOffer, pt, now, now)
        .run();
      return id;
    };
    const dPv = await deal(ptPv, stOrder);
    const dHp = await deal(ptHp, stOrder);
    const dPv2 = await deal(ptPv, stOrder);

    const { id } = (await (await call("/automations", "POST", { name: "Auftrag PV", trigger_type: "crm.deal.status_changed" })).json()) as { id: string };
    const steps = [{ id: "n1", type: "notify", to: "vertrieb@example.test", subject: "Auftrag: {{vorname}}", message: "Montage planen." }];
    expect((await call(`/automations/${id}`, "PUT", { definition: { steps } })).status).toBe(200);
    const missing = await call(`/automations/${id}/activate`, "POST", {});
    expect(((await missing.json()) as { problems: string[] }).problems.join(" ")).toMatch(/Projektstatus/);
    expect((await call(`/automations/${id}`, "PUT", { trigger_config: { statuses: [stOrder], projectTypes: [ptPv] } })).status).toBe(200);
    expect((await call(`/automations/${id}/activate`, "POST", {})).status).toBe(200);

    const t0 = new Date(Date.now() + 1000);
    const ev = async (dealId: string, from: string, to: string) => {
      const evId = `01EV${crypto.randomUUID().replace(/-/g, "").slice(0, 22).toUpperCase()}`;
      await env.DB.prepare(`INSERT INTO events (id, type, contact_id, data, occurred_at, created_at) VALUES (?, 'crm.deal.status_changed', ?, ?, ?, ?)`)
        .bind(evId, kunde, JSON.stringify({ dealId, photovateDealId: `pv-${dealId}`, from, to }), t0.toISOString(), t0.toISOString())
        .run();
    };
    await ev(dPv, stOffer, stOrder); // passt
    await ev(dHp, stOffer, stOrder); // falsche Projektart
    await ev(dPv, stOrder, stOffer); // falscher Zielstatus
    await ev(dPv, stOffer, stOrder); // dasselbe Projekt erneut → kein zweiter Durchlauf
    await ev(dPv2, stOffer, stOrder); // zweites Projekt desselben Kunden → eigener Durchlauf
    expect(await intakeEvents(env as Env, new Date(t0.getTime() + 5000))).toBe(2);

    await processDueRuns(env as Env, provider, () => new Date(t0.getTime() + 10_000), 20);
    const notes = provider.sent.filter((m) => m.to === "vertrieb@example.test" && m.subject === "Auftrag: Anna");
    expect(notes).toHaveLength(2);
    expect(notes[0]!.text).toMatch(/Projektstatus: Angebot verschickt → Auftrag/);
    expect(notes[0]!.text).toMatch(/Photovoltaik/);
    expect(notes[0]!.text).toMatch(/12\.345,50 €/);
  });

  it("startet bei echtem Klick auf ein Interesse (erst nach Beruhigungszeit, je Kontakt und Interesse einmal)", async () => {
    const { call, provider } = setup();
    const { id } = (await (await call("/automations", "POST", { name: "Interesse WP", trigger_type: "contact.interest" })).json()) as { id: string };
    const steps = [{ id: "n1", type: "notify", to: "vertrieb@example.test", subject: "Interesse von {{vorname}}", message: "Anrufen." }];
    expect((await call(`/automations/${id}`, "PUT", { trigger_config: { interests: ["Gibt es nicht"] }, definition: { steps } })).status).toBe(200);
    const bad = await call(`/automations/${id}/activate`, "POST", {});
    expect(((await bad.json()) as { problems: string[] }).problems.join(" ")).toMatch(/Interessen-Liste/);
    expect((await call(`/automations/${id}`, "PUT", { trigger_config: { interests: ["Wärmepumpe", "Stromspeicher"] } })).status).toBe(200);
    expect((await call(`/automations/${id}/activate`, "POST", {})).status).toBe(200);

    const k = await contact("subscribed");
    const t0 = new Date(Date.now() + 10 * 60_000); // nach den Ereignissen anderer Tests
    const ev = async (interest: string, at: Date) => {
      const evId = `01EV${crypto.randomUUID().replace(/-/g, "").slice(0, 22).toUpperCase()}`;
      await env.DB.prepare(`INSERT INTO events (id, type, channel, contact_id, data, occurred_at, created_at) VALUES (?, 'contact.interest', 'email', ?, ?, ?, ?)`)
        .bind(evId, k, JSON.stringify({ interest, link: 1 }), at.toISOString(), at.toISOString())
        .run();
    };
    await ev("Wärmepumpe", t0);
    await ev("Wärmepumpe", t0); // zweiter Klick → kein zweiter Durchlauf
    await ev("Wallbox", t0); // nicht gewählt
    expect(await intakeEvents(env as Env, new Date(t0.getTime() + 3000))).toBe(0); // noch in der Beruhigungszeit
    expect(await intakeEvents(env as Env, new Date(t0.getTime() + 20_000))).toBe(1);
    await ev("Stromspeicher", new Date(t0.getTime() + 30_000)); // anderes Interesse → eigener Durchlauf
    expect(await intakeEvents(env as Env, new Date(t0.getTime() + 60_000))).toBe(1);

    await processDueRuns(env as Env, provider, () => new Date(t0.getTime() + 61_000), 20);
    const notes = provider.sent.filter((m) => m.subject === "Interesse von Anna");
    expect(notes).toHaveLength(2);
    expect(notes.map((n) => n.text).join(" ")).toMatch(/Interesse: Wärmepumpe/);
  });

  it("pflegt Merkmale als feste Liste: anlegen, doppelt, umbenennen, zusammenführen, löschen", async () => {
    const { call } = setup();
    const u = crypto.randomUUID().slice(0, 6);
    const a = (await (await call("/tags", "POST", { name: `  Rückruf   gewünscht ${u} ` })).json()) as { id: string; name: string };
    expect(a.name).toBe(`Rückruf gewünscht ${u}`);
    expect((await call("/tags", "POST", { name: `rückruf gewünscht ${u}` })).status).toBe(409);
    expect((await call("/tags", "POST", { name: "Interesse: Wallbox" })).status).toBe(400);
    const b = (await (await call("/tags", "POST", { name: `Rueckruf ${u}` })).json()) as { id: string };
    const c1 = await contact("subscribed");
    const now = new Date().toISOString();
    await env.DB.prepare(`INSERT INTO contact_tags (contact_id, tag_id, created_at) VALUES (?, ?, ?)`).bind(c1, b.id, now).run();

    // Automation nutzt das falsch geschriebene Merkmal (Schritt + Bedingung)
    const { id } = (await (await call("/automations", "POST", { name: `Tags ${u}`, trigger_type: "lead.received" })).json()) as { id: string };
    const steps = [
      { id: "c", type: "condition", match: "all", rules: [{ field: "tag", op: "any", values: [b.id] }], yes: [{ id: "t", type: "tag", action: "add", tag: `Rueckruf ${u}` }], no: [] },
    ];
    await call(`/automations/${id}`, "PUT", { definition: { steps } });
    expect((await call(`/tags/${b.id}`, "DELETE")).status).toBe(409); // in Benutzung

    expect((await call(`/tags/${b.id}`, "PUT", { name: `Rückruf gewünscht ${u}` })).status).toBe(409); // gibt es schon
    const m = (await (await call(`/tags/${b.id}`, "PUT", { name: `Rückruf gewünscht ${u}`, merge: true })).json()) as { merged: boolean; id: string };
    expect(m).toMatchObject({ merged: true, id: a.id });
    const ct = await env.DB.prepare(`SELECT tag_id FROM contact_tags WHERE contact_id = ?`).bind(c1).all<{ tag_id: string }>();
    expect(ct.results.map((r) => r.tag_id)).toEqual([a.id]);
    const def = (await (await call(`/automations/${id}`)).json()) as { definition: { steps: { rules: { values: string[] }[]; yes: { tag: string }[] }[] } };
    expect(def.definition.steps[0]!.rules[0]!.values).toEqual([a.id]);
    expect(def.definition.steps[0]!.yes[0]!.tag).toBe(`Rückruf gewünscht ${u}`);

    // Unbekanntes Merkmal → Aktivieren nicht möglich
    await call(`/automations/${id}`, "PUT", { definition: { steps: [{ id: "t", type: "tag", action: "add", tag: "Wild geschrieben" }] } });
    const act = await call(`/automations/${id}/activate`, "POST", {});
    expect(((await act.json()) as { problems: string[] }).problems.join(" ")).toMatch(/nicht in der Merkmal-Liste/);

    const list = (await (await call("/tags")).json()) as { items: { name: string; contacts: number }[] };
    expect(list.items.find((x) => x.name === `Rückruf gewünscht ${u}`)?.contacts).toBe(1);
    expect(list.items.some((x) => x.name.startsWith("Interesse: "))).toBe(false);
    await call(`/automations/${id}`, "DELETE");
    expect((await call(`/tags/${a.id}`, "DELETE")).status).toBe(200);
  });

  it("übernimmt den Inhalt eines vorhandenen Newsletters in die Schritt-Mail", async () => {
    const { call } = setup();
    const { id, mailId } = await build(call);
    const nl = (await (await call("/campaigns", "POST", { name: "Vorlage Wärmepumpe" })).json()) as { id: string };
    expect((await call(`/automations/${id}/emails/${mailId}/copy-from`, "POST", { sourceId: nl.id })).status).toBe(400); // noch leer
    await call(`/campaigns/${nl.id}`, "PUT", { subject: "Ihre Wärmepumpe", html: "<p>Hallo {{unsubscribe_url}}</p>", text: "Hallo {{unsubscribe_url}}", design: { v: 2, blocks: [] } });
    expect((await call(`/automations/${id}/emails/${mailId}/copy-from`, "POST", { sourceId: nl.id })).status).toBe(200);
    const copy = (await (await call(`/campaigns/${mailId}`)).json()) as { campaign: { subject: string; automation_id: string }; html: string };
    expect(copy.campaign.subject).toBe("Ihre Wärmepumpe");
    expect(copy.campaign.automation_id).toBe(id);
    expect(copy.html).toContain("Hallo");
    // Fremde Mail (nicht von dieser Automation) wird nicht überschrieben
    expect((await call(`/automations/${id}/emails/${nl.id}/copy-from`, "POST", { sourceId: mailId })).status).toBe(404);
  });

  it("verschiebt auf Mo–Fr 9–17 Uhr deutscher Zeit", () => {
    // Fr 12.12.2025? → nutze festen Termin: Samstag 2026-12-12 10:00 UTC = 11:00 Berlin → Montag 9:00 Berlin = 08:00 UTC
    expect(nextBusinessTime(new Date("2026-12-12T10:00:00Z")).toISOString()).toBe("2026-12-14T08:00:00.000Z");
    expect(nextBusinessTime(new Date("2026-12-14T10:30:00Z")).toISOString()).toBe("2026-12-14T10:30:00.000Z");
    expect(nextBusinessTime(new Date("2026-07-03T16:10:00Z")).toISOString()).toBe("2026-07-06T07:00:00.000Z"); // Fr 18:10 Sommerzeit
  });
});

describe("Datensicherung", () => {
  it("liefert alle Tabellen seitenweise und protokolliert den Start", async () => {
    const { call } = setup();
    const k = await contact("subscribed");
    const ov = (await (await call("/backup?start=1")).json()) as { tables: { name: string; rows: number }[] };
    const names = ov.tables.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["contacts", "consents", "campaigns", "events", "settings"]));
    expect(names.some((n) => n.startsWith("sqlite_") || n.startsWith("_cf_") || n === "d1_migrations")).toBe(false);
    const contactsCount = ov.tables.find((t) => t.name === "contacts")!.rows;
    const all: { id: string }[] = [];
    let after: number | null = 0;
    while (after !== null) {
      const page = (await (await call(`/backup/contacts?after=${after}`)).json()) as { rows: { id: string; _rowid?: number }[]; next: number | null };
      expect(page.rows[0]?._rowid).toBeUndefined();
      all.push(...page.rows);
      after = page.next;
    }
    expect(all).toHaveLength(contactsCount);
    expect(all.some((r) => r.id === k)).toBe(true);
    expect((await call("/backup/sqlite_master")).status).toBe(404);
    expect((await call(`/backup/contacts;DROP`)).status).toBe(404);
    const logged = await env.DB.prepare(`SELECT COUNT(*) AS n FROM events WHERE type = 'backup.downloaded'`).first<{ n: number }>();
    expect(logged!.n).toBeGreaterThan(0);
  });
});

describe("Jährliche Anlässe", () => {
  it("29. Februar wird in Nicht-Schaltjahren am 28. gefeiert", () => {
    expect(monthDaysFor("2027-02-28")).toEqual(["02-28", "02-29"]);
    expect(monthDaysFor("2028-02-28")).toEqual(["02-28"]);
    expect(monthDaysFor("2028-02-29")).toEqual(["02-29"]);
  });

  it("Geburtstag und Anlagen-Jahrestag: einmal am Tag ab 9 Uhr, einmal je Kontakt und Jahr, Anlage erst ab dem ersten Jahrestag", async () => {
    const { call, provider } = setup();
    const cursorBefore = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'automation_cursor'`).first<{ value: string }>();
    const make = async (trigger: string, cfg: Record<string, unknown> = {}) => {
      const { id } = (await (await call("/automations", "POST", { name: trigger, trigger_type: trigger })).json()) as { id: string };
      const steps = [{ id: "n1", type: "notify", to: "team@example.test", subject: `${trigger} {{vorname}} {{anlage_jahre}}`, message: "Gratulieren." }];
      expect((await call(`/automations/${id}`, "PUT", { trigger_config: cfg, definition: { steps } })).status).toBe(200);
      expect((await call(`/automations/${id}/activate`, "POST", {})).status).toBe(200);
      return id;
    };
    const bday = await make("contact.birthday");
    const plant = await make("plant.anniversary", { years: [1, 5] });

    const born29 = await contact("subscribed");
    const born28 = await contact("none");
    const other = await contact("subscribed");
    const plant1 = await contact("subscribed");
    const plant3 = await contact("subscribed");
    const plantNew = await contact("subscribed");
    const set = (id: string, col: string, v: string) => env.DB.prepare(`UPDATE contacts SET ${col} = ? WHERE id = ?`).bind(v, id).run();
    await set(born29, "birth_date", "1980-02-29");
    await set(born28, "birth_date", "1975-02-28");
    await set(other, "birth_date", "1990-03-01");
    await set(plant1, "plant_commissioned", "2026-02-28");
    await set(plant3, "plant_commissioned", "2024-02-28");
    await set(plantNew, "plant_commissioned", "2027-02-28");

    // 28.02.2027 (kein Schaltjahr): 8 Uhr deutscher Zeit = noch nichts, 9:30 Uhr = Lauf.
    expect(await runAnniversaryTick(env as Env, new Date("2027-02-28T07:00:00Z"))).toBeNull();
    const day = new Date("2027-02-28T08:30:00Z");
    const r = await runAnniversaryTick(env as Env, day);
    expect(r).not.toBeNull();
    expect(await runAnniversaryTick(env as Env, new Date("2027-02-28T12:00:00Z"))).toBeNull(); // nur einmal am Tag

    const mine = [born29, born28, other, plant1, plant3, plantNew];
    const evs = await env.DB.prepare(`SELECT type, contact_id, data FROM events WHERE type IN ('contact.birthday', 'plant.anniversary') AND contact_id IN (${mine.map(() => "?").join(",")})`)
      .bind(...mine)
      .all<{ type: string; contact_id: string; data: string }>();
    const by = (t: string) => evs.results.filter((e) => e.type === t).map((e) => e.contact_id).sort();
    expect(by("contact.birthday")).toEqual([born29, born28].sort());
    expect(by("plant.anniversary")).toEqual([plant1, plant3].sort()); // neue Anlage (0 Jahre) nicht

    // Für die Aufnahme: Ereignisse auf den Testtag legen.
    await env.DB.prepare(`UPDATE events SET created_at = occurred_at WHERE type IN ('contact.birthday', 'plant.anniversary') AND contact_id IN (${mine.map(() => "?").join(",")})`).bind(...mine).run();
    await env.DB.prepare(`UPDATE settings SET value = ? WHERE key = 'automation_cursor'`).bind(day.toISOString()).run();
    // Geburtstag: beide Kontakte; Anlage: nur 1. Jahrestag (3. Jahrestag nicht gewählt).
    expect(await intakeEvents(env as Env, new Date(day.getTime() + 5000))).toBe(3);
    const runs = await env.DB.prepare(`SELECT automation_id, contact_id, context FROM automation_runs WHERE automation_id IN (?, ?)`).bind(bday, plant).all<{ automation_id: string; contact_id: string; context: string }>();
    expect(runs.results.filter((x) => x.automation_id === plant).map((x) => x.contact_id)).toEqual([plant1]);
    expect(JSON.parse(runs.results.find((x) => x.contact_id === plant1)!.context)).toMatchObject({ occasion: "plant.anniversary:2027", years: 1 });

    // Dasselbe Jahr erneut (z. B. doppeltes Ereignis) → kein zweiter Durchlauf.
    await env.DB.prepare(`INSERT INTO events (id, type, contact_id, data, occurred_at, created_at) VALUES (?, 'contact.birthday', ?, ?, ?, ?)`)
      .bind(`01EVBDAY${crypto.randomUUID().replace(/-/g, "").slice(0, 18).toUpperCase()}`, born29, JSON.stringify({ year: 2027 }), new Date(day.getTime() + 60_000).toISOString(), new Date(day.getTime() + 60_000).toISOString())
      .run();
    expect(await intakeEvents(env as Env, new Date(day.getTime() + 70_000))).toBe(0);

    await processDueRuns(env as Env, provider, () => new Date(day.getTime() + 80_000), 20);
    const notes = provider.sent.filter((m) => m.to === "team@example.test" && m.subject.startsWith("plant.anniversary"));
    expect(notes).toHaveLength(1);
    expect(notes[0]!.text).toMatch(/PV-Anlage seit 1 Jahr in Betrieb \(Inbetriebnahme 28\.02\.2026\)/);

    // Aufräumen: Automationen pausieren, Lesemarke zurück (andere Tests nutzen „jetzt“).
    for (const id of [bday, plant]) await call(`/automations/${id}/pause`, "POST", {});
    if (cursorBefore) await env.DB.prepare(`UPDATE settings SET value = ? WHERE key = 'automation_cursor'`).bind(cursorBefore.value).run();
  });
});
