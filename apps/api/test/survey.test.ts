import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { normalizeSurveySettings, npsCategory, npsValue } from "@pv/shared";
import { createApp } from "../src/app.js";
import { intakeEvents } from "../src/automations/engine.js";
import type { Env } from "../src/env.js";
import { SendService, stripGoogleFonts } from "../src/mail/send-service.js";
import { recipientsWhere } from "../src/segments/query.js";
import { countRows, insertContact, RecordingMailProvider } from "./helpers.js";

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

const app = createApp({ accessKeys: () => keys });
const call = async (path: string, method = "GET", body?: unknown) =>
  app.request(`/api/admin${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, env as Env);
const form = { "content-type": "application/x-www-form-urlencoded" };
const uid = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase();

const HTML = `<p>Wie zufrieden?</p><a href="{{survey_url}}?s=0">0</a><a href="{{survey_url}}?s=10">10</a><a href="{{unsubscribe_url}}">Abmelden</a>`;

async function sendSurvey(contactId: string, email: string, kind: "campaign" | "test" = "campaign") {
  const provider = new RecordingMailProvider();
  const out = await new SendService(env, provider).sendEmail({
    to: email,
    contactId: kind === "test" ? undefined : contactId,
    kind,
    subject: "Ihre Meinung",
    html: HTML,
    text: "Antwort: {{survey_url}}",
  });
  expect(out.status).toBe("sent");
  const html = provider.sent[0]!.html;
  const m = html.match(/href="([^"]+\/f\/umfrage\/[^"?]+)\?s=10"/);
  expect(m).toBeTruthy();
  expect(provider.sent[0]!.text).toContain("/f/umfrage/");
  expect(html).not.toContain("{{survey_url}}");
  return { messageId: out.messageId, path: new URL(m![1]!).pathname };
}

describe("Keine Google-Schriften in Mails", () => {
  it("entfernt MJML-Standardlinks auf fonts.googleapis.com", () => {
    const mjmlHead = `<!--[if !mso]><!--><link href="https://fonts.googleapis.com/css?family=Lato:300,400,500,700" rel="stylesheet" type="text/css"><style type="text/css">@import url(https://fonts.googleapis.com/css?family=Lato:300,400,500,700);</style><!--<![endif]--><style>@font-face{src:url(https://pv.example/f/fonts/lato-400.woff2)}</style>`;
    const out = stripGoogleFonts(mjmlHead);
    expect(out).not.toContain("googleapis");
    expect(out).toContain("/f/fonts/lato-400.woff2");
  });
});

describe("NPS-Rechnung", () => {
  it("Gruppen und Wert", () => {
    expect([0, 6, 7, 8, 9, 10].map(npsCategory)).toEqual(["detractor", "detractor", "passive", "passive", "promoter", "promoter"]);
    expect(npsValue({ promoter: 6, passive: 2, detractor: 2 })).toBe(40);
    expect(npsValue({ promoter: 0, passive: 0, detractor: 0 })).toBeNull();
  });
  it("Bewertungslink nur https", () => {
    expect(normalizeSurveySettings({ reviewUrl: "http://g.page/x" }).reviewUrl).toBe("");
    expect(normalizeSurveySettings({ reviewUrl: "https://g.page/r/abc/review" }).reviewUrl).toBe("https://g.page/r/abc/review");
  });
});

describe("Antwortseite", () => {
  it("GET speichert nichts, POST speichert, Änderung überschreibt, nur erste Antwort löst aus", async () => {
    const id = `01JSRV${uid()}`;
    const email = `srv-${id}@example.test`.toLowerCase();
    await insertContact(id, email, "subscribed");
    const { path, messageId } = await sendSurvey(id, email);

    const page = await (await app.request(`${path}?s=3`, {}, env)).text();
    expect(page).toContain('value="3" checked');
    expect(await countRows("survey_responses", "message_id = ?", messageId)).toBe(0);

    await call("/survey/settings", "PUT", { reviewUrl: "https://g.page/r/test/review" });
    const res = await app.request(path, { method: "POST", headers: form, body: "score=3&comment=Montage+hat+gedauert" }, env);
    const thanks = await res.text();
    expect(res.status).toBe(200);
    expect(thanks).toContain("wir melden uns");
    // Bitte um Bewertung an alle (kein „Review Gating“)
    expect(thanks).toContain("https://g.page/r/test/review");

    const row = await env.DB.prepare(`SELECT score, category, comment, contact_id FROM survey_responses WHERE message_id = ?`).bind(messageId).first();
    expect(row).toEqual({ score: 3, category: "detractor", comment: "Montage hat gedauert", contact_id: id });
    expect(await env.DB.prepare(`SELECT nps_score, nps_category FROM contacts WHERE id = ?`).bind(id).first()).toEqual({ nps_score: 3, nps_category: "detractor" });

    await app.request(path, { method: "POST", headers: form, body: "score=9&comment=" }, env);
    expect(await countRows("survey_responses", "message_id = ?", messageId)).toBe(1);
    expect(await env.DB.prepare(`SELECT score, comment FROM survey_responses WHERE message_id = ?`).bind(messageId).first()).toEqual({ score: 9, comment: null });
    expect(await countRows("events", "type = 'survey.answered' AND message_id = ?", messageId)).toBe(1);
    expect(await countRows("events", "type = 'survey.updated' AND message_id = ?", messageId)).toBe(1);
    expect(await (await app.request(path, {}, env)).text()).toContain("bereits geantwortet");

    // Ungültige Zahl, falsches Token
    expect((await app.request(path, { method: "POST", headers: form, body: "score=11" }, env)).status).toBe(400);
    expect((await app.request(`${path.slice(0, -3)}xyz`, {}, env)).status).toBe(400);

    // Zielgruppenfeld „Zufriedenheit“ (Bedingung ohne Empfänger-Grundregel)
    const w = await recipientsWhere(env.DB, { version: 1, match: "all", rules: [{ field: "nps_category", op: "any", values: ["promoter"] }] });
    const hit = await env.DB.prepare(`SELECT COUNT(*) AS n FROM contacts c WHERE ${w.sql} AND c.id = ?`).bind(...w.params, id).first<{ n: number }>();
    expect(hit!.n).toBe(1);

    // Auswertung und Kontaktfenster
    const ov = (await (await call("/survey?days=30")).json()) as { overview: { total: number; recent: { contact_id: string; score: number }[] } };
    expect(ov.overview.total).toBeGreaterThanOrEqual(1);
    expect(ov.overview.recent.some((r) => r.contact_id === id && r.score === 9)).toBe(true);
    const cw = (await (await call(`/survey/contacts/${id}`)).json()) as { items: unknown[] };
    expect(cw.items).toHaveLength(1);
  });

  it("Testmail: Seite zeigt Hinweis und speichert nichts", async () => {
    const { path, messageId } = await sendSurvey("", `test-${uid()}@example.test`.toLowerCase(), "test");
    const res = await app.request(path, { method: "POST", headers: form, body: "score=10" }, env);
    expect(await res.text()).toContain("nicht gespeichert");
    expect(await countRows("survey_responses", "message_id = ?", messageId)).toBe(0);
  });
});

describe("Auswertung nach Projektart", () => {
  it("ordnet Antworten über das Projekt der Projektart zu", async () => {
    const t = uid();
    const now = new Date().toISOString();
    await env.DB.prepare(`INSERT OR REPLACE INTO crm_lookups (system, kind, external_id, name, updated_at) VALUES ('photovate', 'project_type', ?, ?, ?)`).bind(`pt-${t}`, `Speicher ${t}`, now).run();
    for (const [i, score] of [10, 9, 4].entries()) {
      const deal = `01JSRD${t}${i}`;
      await env.DB.prepare(`INSERT INTO crm_deals (id, photovate_id, photovate_contact_id, project_type_id, created_at, updated_at) VALUES (?, ?, 'x', ?, ?, ?)`)
        .bind(deal, `pv-${t}-${i}`, `pt-${t}`, now, now)
        .run();
      await env.DB.prepare(`INSERT INTO survey_responses (id, message_id, deal_id, score, category, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .bind(`01JSRR${t}${i}`, `msg-${t}-${i}`, deal, score, npsCategory(score), now, now)
        .run();
    }
    const ov = (await (await call("/survey?days=30")).json()) as { overview: { byProjectType: { name: string; total: number; nps: number }[] } };
    expect(ov.overview.byProjectType.find((r) => r.name === `Speicher ${t}`)).toMatchObject({ total: 3, nps: 33 });
  });
});

describe("Auslöser „Zufriedenheitsumfrage beantwortet“", () => {
  it("startet nur für die gewählte Gruppe, einmal je Kontakt", async () => {
    const { id } = (await (await call("/automations", "POST", { name: "Kritisch → Rückruf", trigger_type: "survey.answered" })).json()) as { id: string };
    const steps = [{ id: "n1", type: "notify", to: "team@example.test", subject: "Kritische Antwort", message: "" }];
    expect((await call(`/automations/${id}`, "PUT", { trigger_config: { npsCategories: ["detractor", "bogus"] }, definition: { steps } })).status).toBe(200);
    const a = (await (await call(`/automations/${id}`)).json()) as { automation: { trigger_config: string } } & Record<string, unknown>;
    expect(JSON.stringify(a)).toContain('"npsCategories":["detractor"]');
    expect((await call(`/automations/${id}/activate`, "POST", {})).status).toBe(200);
    await env.DB.prepare(`UPDATE automations SET status = 'paused' WHERE id <> ? AND status = 'active'`).bind(id).run();
    const start = new Date(Date.now() - 1000);
    await env.DB.prepare(`INSERT INTO settings (key, value, updated_at) VALUES ('automation_cursor', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`)
      .bind(start.toISOString(), start.toISOString())
      .run();

    const answer = async (score: number) => {
      const cid = `01JSRA${uid()}`;
      const email = `srva-${cid}@example.test`.toLowerCase();
      await insertContact(cid, email, "subscribed");
      const { path } = await sendSurvey(cid, email);
      await app.request(path, { method: "POST", headers: form, body: `score=${score}` }, env);
      return { cid, path };
    };
    const bad = await answer(2);
    await answer(10);
    expect(await intakeEvents(env as Env, new Date(Date.now() + 5000))).toBe(1);
    const run = await env.DB.prepare(`SELECT contact_id, context FROM automation_runs WHERE automation_id = ?`).bind(id).first<{ contact_id: string; context: string }>();
    expect(run!.contact_id).toBe(bad.cid);
    expect(JSON.parse(run!.context)).toMatchObject({ trigger: "survey.answered", npsScore: 2, npsCategory: "detractor" });
  });
});
