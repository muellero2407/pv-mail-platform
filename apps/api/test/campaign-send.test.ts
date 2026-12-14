import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { processSendJob, runCampaignTick } from "../src/campaigns/sending.js";
import type { Env, SendJob } from "../src/env.js";
import { MailProviderError, type MailProvider, type OutgoingEmail, type SendResult } from "../src/mail/mail-provider.js";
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

class FakeQueue {
  jobs: SendJob[] = [];
  async send(body: SendJob) {
    this.jobs.push(body);
  }
  async sendBatch(msgs: { body: SendJob }[]) {
    this.jobs.push(...msgs.map((m) => m.body));
  }
  take(): SendJob[] {
    const j = this.jobs;
    this.jobs = [];
    return j;
  }
}

const HTML = `<p>Hallo {{vorname|du}},</p><p>Müller systems GmbH · Musterstraße 1 · 90402 Nürnberg</p><a href="{{unsubscribe_url}}">Abmelden</a>`;
const TEXT = `Hallo {{vorname|du}}\n\nMusterstraße 1\n\nAbmelden: {{unsubscribe_url}}`;

async function setup(opts: { queue?: boolean } = {}) {
  const queue = new FakeQueue();
  const testEnv = { ...env, SEND_QUEUE: opts.queue === false ? undefined : (queue as unknown as Queue<SendJob>), SEND_BATCH_SIZE: "2" } as Env;
  const app = createApp({ accessKeys: () => keys });
  const call = async (path: string, method = "GET", body?: unknown) =>
    app.request(`/api/admin${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, testEnv);

  const city = `Versandort-${crypto.randomUUID().slice(0, 8)}`;
  const id = (s: string) => `send-${city}-${s}`.toLowerCase();
  const now = new Date().toISOString();
  const people = [
    { k: "anna", first: "Anna", status: "subscribed" },
    { k: "bernd", first: "Bernd", status: "subscribed" },
    { k: "clara", first: null, status: "subscribed" },
    { k: "dora", first: "Dora", status: "none" },
  ];
  for (const p of people) {
    await env.DB.prepare(`INSERT INTO contacts (id, email, first_name, status, city, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .bind(id(p.k), `${id(p.k)}@example.test`, p.first, p.status, city, now, now)
      .run();
  }
  const seg = (await (await call("/segments", "POST", { name: `Ort ${city}`, definition: { match: "all", rules: [{ field: "city", op: "any", values: [city] }] } })).json()) as {
    id: string;
  };
  const camp = (await (await call("/campaigns", "POST", { name: "Versandtest" })).json()) as { id: string };
  const save = (html = HTML, text = TEXT) => call(`/campaigns/${camp.id}`, "PUT", { subject: "Neues für {{vorname|Sie}}", segment_id: seg.id, html, text, design: {} });
  expect((await save()).status).toBe(200);
  return { call, queue, testEnv, camp, id, city };
}

describe("Newsletter-Versand", () => {
  it("verschickt an die Zielgruppe – personalisiert, ohne Doppelversand, prüft Einwilligung beim Versand", async () => {
    const { call, queue, testEnv, camp, id } = await setup();
    const start = await call(`/campaigns/${camp.id}/send`, "POST", {});
    expect(start.status).toBe(200);
    expect(await start.json()).toMatchObject({ status: "sending", recipients: 3 });
    const jobs = queue.take();
    expect(jobs.map((j) => j.messageIds.length).sort()).toEqual([1, 2]); // 3 Empfänger, Päckchen à 2
    expect(JSON.stringify(jobs)).not.toContain("@"); // keine Adressen in der Queue

    // Bernd meldet sich zwischen Start und Versand ab → wird nicht angeschrieben.
    await env.DB.prepare(`UPDATE contacts SET status = 'unsubscribed' WHERE id = ?`).bind(id("bernd")).run();

    const provider = new RecordingMailProvider();
    for (const j of jobs) expect(await processSendJob(testEnv, j, provider)).toEqual({ action: "ack" });
    // Doppelte Zustellung der Queue: nichts wird doppelt gesendet.
    for (const j of jobs) await processSendJob(testEnv, j, provider);

    expect(provider.sent.map((m) => m.to).sort()).toEqual([`${id("anna")}@example.test`, `${id("clara")}@example.test`]);
    const anna = provider.sent.find((m) => m.to.startsWith(id("anna")))!;
    expect(anna.subject).toBe("Neues für Anna");
    expect(anna.html).toContain("Hallo Anna,");
    expect(anna.html).not.toContain("{{unsubscribe_url}}");
    expect(anna.headers?.["List-Unsubscribe"]).toMatch(/^<https:\/\/.+\/u\/[0-9A-F]{26}\./);
    expect(provider.sent.find((m) => m.to.startsWith(id("clara")))!.html).toContain("Hallo du,");

    const prog = (await (await call(`/campaigns/${camp.id}/progress`)).json()) as { campaign: { status: string; recipients_total: number }; progress: Record<string, number> };
    expect(prog.campaign).toMatchObject({ status: "sent", recipients_total: 3 });
    expect(prog.progress).toMatchObject({ total: 3, sent: 2, suppressed: 1, queued: 0 });

    // Nach dem Versand nicht mehr änderbar, kein zweiter Versand.
    expect((await call(`/campaigns/${camp.id}/send`, "POST", {})).status).toBe(409);
    expect((await call(`/campaigns/${camp.id}`, "PUT", { subject: "x" })).status).toBe(409);
  });

  it("verlangt Queue, Anschrift und Empfänger", async () => {
    const noQueue = await setup({ queue: false });
    expect((await noQueue.call(`/campaigns/${noQueue.camp.id}/send`, "POST", {})).status).toBe(503);

    const s = await setup();
    await s.call(`/campaigns/${s.camp.id}`, "PUT", { html: HTML.replace("Musterstraße 1", "[Anschrift ergänzen]"), text: TEXT });
    const r = await s.call(`/campaigns/${s.camp.id}/send`, "POST", {});
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: "address_missing" });

    const empty = await setup();
    await env.DB.prepare(`UPDATE contacts SET status = 'none' WHERE city = ?`).bind(empty.city).run();
    const e = await empty.call(`/campaigns/${empty.camp.id}/send`, "POST", {});
    expect(await e.json()).toEqual({ error: "no_recipients" });
  });

  it("plant den Versand und startet ihn im Minuten-Takt", async () => {
    const { call, queue, testEnv, camp } = await setup();
    const at = new Date(Date.now() + 3600_000).toISOString();
    const r = await call(`/campaigns/${camp.id}/send`, "POST", { scheduledAt: at });
    expect(await r.json()).toMatchObject({ status: "scheduled", scheduledAt: at, recipients: 3 });
    expect((await call(`/campaigns/${camp.id}/send`, "POST", { scheduledAt: new Date(Date.now() + 90 * 86_400_000).toISOString() })).status).toBe(409);

    expect((await runCampaignTick(testEnv, new Date())).started).not.toContain(camp.id);
    expect(queue.jobs.length).toBe(0);
    const tick = await runCampaignTick(testEnv, new Date(Date.now() + 2 * 3600_000));
    expect(tick.started).toContain(camp.id);
    expect(queue.take().flatMap((j) => j.messageIds).length).toBe(3);

    // Planung aufheben geht nur, solange noch nicht gestartet.
    expect((await call(`/campaigns/${camp.id}/unschedule`, "POST", {})).status).toBe(409);
  });

  it("Planung aufheben, pausieren, fortsetzen, abbrechen, Wiederholung bei Drosselung", async () => {
    const a = await setup();
    await a.call(`/campaigns/${a.camp.id}/send`, "POST", { scheduledAt: new Date(Date.now() + 3600_000).toISOString() });
    expect((await a.call(`/campaigns/${a.camp.id}/unschedule`, "POST", {})).status).toBe(200);
    expect(((await (await a.call(`/campaigns/${a.camp.id}`)).json()) as { campaign: { status: string } }).campaign.status).toBe("draft");

    const { call, queue, testEnv, camp } = await setup();
    await call(`/campaigns/${camp.id}/send`, "POST", {});
    const jobs = queue.take();
    expect((await call(`/campaigns/${camp.id}/pause`, "POST", {})).status).toBe(200);
    const provider = new RecordingMailProvider();
    for (const j of jobs) await processSendJob(testEnv, j, provider);
    expect(provider.sent.length).toBe(0); // pausiert: nichts verschickt

    expect((await call(`/campaigns/${camp.id}/resume`, "POST", {})).status).toBe(200);
    const again = queue.take();
    expect(again.flatMap((j) => j.messageIds).length).toBe(3);

    // SES drosselt: Päckchen wird später erneut zugestellt, Nachricht bleibt wartend.
    const throttled: MailProvider = { name: "ses", send: async (_: OutgoingEmail): Promise<SendResult> => Promise.reject(new MailProviderError("Throttling", 429, true)) };
    expect(await processSendJob(testEnv, again[0]!, throttled)).toEqual({ action: "retry", delaySeconds: 30 });
    expect((await (await call(`/campaigns/${camp.id}/progress`)).json()) as { progress: { queued: number } }).toMatchObject({ progress: { queued: 3 } });

    await processSendJob(testEnv, again[0]!, provider);
    expect((await call(`/campaigns/${camp.id}/cancel`, "POST", {})).status).toBe(200);
    for (const j of again) await processSendJob(testEnv, j, provider);
    const p = (await (await call(`/campaigns/${camp.id}/progress`)).json()) as { campaign: { status: string }; progress: { sent: number; failed: number; queued: number } };
    expect(p.campaign.status).toBe("cancelled");
    expect(p.progress.queued).toBe(0);
    expect(p.progress.sent + p.progress.failed).toBe(3);
    expect(provider.sent.length).toBe(p.progress.sent);
  });

  it("Wächter reiht hängende Nachrichten erneut ein", async () => {
    const { call, queue, testEnv, camp } = await setup();
    await call(`/campaigns/${camp.id}/send`, "POST", {});
    queue.take(); // Päckchen „verloren“
    expect((await runCampaignTick(testEnv, new Date(Date.now() + 5 * 60_000))).requeued).toBe(0);
    const later = await runCampaignTick(testEnv, new Date(Date.now() + 31 * 60_000));
    expect(later.requeued).toBeGreaterThanOrEqual(3);
    expect(queue.take().flatMap((j) => j.messageIds).length).toBeGreaterThanOrEqual(3);
  });
});

describe("Bausteine nur für bestimmte Empfänger", () => {
  it("zeigt den Baustein nur Empfängern, die die Bedingung erfüllen – im Versand, in Testmails und in der Zählung", async () => {
    const { call, queue, testEnv, camp, id } = await setup();
    await env.DB.prepare(`UPDATE contacts SET plant_kwp = 9.8 WHERE id = ?`).bind(id("anna")).run();
    const html = `${HTML}<!--pv-if:pv1--><p>Nur mit Anlage</p><!--/pv-if:pv1--><p>Für alle</p>`;
    const text = `${TEXT}\n\n<!--pv-if:pv1-->\nNur mit Anlage\n<!--/pv-if:pv1-->\n\nFür alle`;
    const design = { version: 2, blocks: [{ id: "pv1", type: "text", html: "<p>Nur mit Anlage</p>", align: "left", audience: { match: "all", rules: [{ field: "has_plant", op: "yes", values: [] }] } }] };
    const campaign = (await (await call(`/campaigns/${camp.id}`)).json()) as { campaign: { segment_id: string } };
    expect((await call(`/campaigns/${camp.id}`, "PUT", { subject: "Hallo", segment_id: campaign.campaign.segment_id, html, text, design })).status).toBe(200);

    // Zählung im Editor (auch für ungespeicherte Bedingungen)
    const check = (await (
      await call(`/campaigns/${camp.id}/audience-check`, "POST", { audiences: { pv1: design.blocks[0]!.audience, "bad id!": design.blocks[0]!.audience }, contactId: id("clara") })
    ).json()) as { total: number; counts: Record<string, number>; visible: Record<string, boolean> };
    expect(check).toMatchObject({ total: 3, counts: { pv1: 1 }, visible: { pv1: false } });
    expect(Object.keys(check.counts)).toEqual(["pv1"]);

    // Testmail: bekannte Kontakte sehen ihre Fassung, fremde Adressen alles
    const tp = new RecordingMailProvider();
    const testApp = createApp({ accessKeys: () => keys, mailProvider: () => tp });
    const testRes = await testApp.request(
      `/api/admin/campaigns/${camp.id}/test`,
      { method: "POST", headers: await auth(), body: JSON.stringify({ to: [`${id("clara")}@example.test`, "fremd@example.test"] }) },
      testEnv,
    );
    expect(((await testRes.json()) as { results: { status: string }[] }).results.map((r) => r.status)).toEqual(["sent", "sent"]);
    expect(tp.sent[0]!.html).not.toContain("Nur mit Anlage");
    expect(tp.sent[1]!.html).toContain("Nur mit Anlage");
    expect(tp.sent.every((m) => !m.html.includes("pv-if"))).toBe(true);

    expect((await call(`/campaigns/${camp.id}/send`, "POST", {})).status).toBe(200);
    const provider = new RecordingMailProvider();
    for (const j of queue.take()) await processSendJob(testEnv, j, provider);
    const anna = provider.sent.find((m) => m.to.startsWith(id("anna")))!;
    const clara = provider.sent.find((m) => m.to.startsWith(id("clara")))!;
    expect(anna.html).toContain("Nur mit Anlage");
    expect(anna.text).toContain("Nur mit Anlage");
    expect(clara.html).not.toContain("Nur mit Anlage");
    expect(clara.text).not.toContain("Nur mit Anlage");
    for (const m of [anna, clara]) {
      expect(m.html).toContain("Für alle");
      expect(m.html).not.toContain("pv-if");
      expect(m.text).not.toContain("pv-if");
    }
  });
});

describe("A/B-Test Betreff", () => {
  it("prüft Betreff B und Mindestzahl, Testmail schickt beide Fassungen", async () => {
    const { call, camp } = await setup();
    await call(`/campaigns/${camp.id}`, "PUT", { ab: { subjectB: "neues für {{vorname|sie}}" } });
    expect(await (await call(`/campaigns/${camp.id}/send`, "POST", {})).json()).toEqual({ error: "ab_same_subject" });
    await call(`/campaigns/${camp.id}`, "PUT", { ab: { subjectB: "Anderer Betreff" } });
    expect(await (await call(`/campaigns/${camp.id}/send`, "POST", {})).json()).toEqual({ error: "ab_too_few", recipients: 3, min: 100 });
    const detail = (await (await call(`/campaigns/${camp.id}`)).json()) as { campaign: { ab_config: { subjectB: string; percent: number } } };
    expect(detail.campaign.ab_config).toMatchObject({ subjectB: "Anderer Betreff", percent: 20 });

    const t = (await (await call(`/campaigns/${camp.id}/test`, "POST", { to: "ab-test@example.test" })).json()) as { results: unknown[] };
    expect(t.results).toHaveLength(2);
    const subjects = (
      await env.DB.prepare(`SELECT subject FROM messages WHERE campaign_id = ? AND kind = 'test' ORDER BY subject`).bind(camp.id).all<{ subject: string }>()
    ).results.map((r) => r.subject);
    expect(subjects).toEqual(["[Test A] Neues für Sie", "[Test B] Anderer Betreff"]);

    // A/B wieder aus → normaler Versand möglich
    await call(`/campaigns/${camp.id}`, "PUT", { ab: null });
    expect((await call(`/campaigns/${camp.id}/send`, "POST", {})).status).toBe(200);
  });

  it("schickt erst die Testgruppen, dann den Gewinner an den Rest", async () => {
    const { call, queue, testEnv, camp, city, id } = await setup();
    const now = new Date().toISOString();
    const stmts = Array.from({ length: 117 }, (_, i) =>
      env.DB.prepare(`INSERT INTO contacts (id, email, first_name, status, city, created_at, updated_at) VALUES (?, ?, 'X', 'subscribed', ?, ?, ?)`).bind(
        id(`ab${i}`),
        `${id(`ab${i}`)}@example.test`,
        city,
        now,
        now,
      ),
    );
    await env.DB.batch(stmts);
    const htmlB = HTML.replace("<p>Hallo", "<p>VORSCHAU-B</p><p>Hallo");
    expect((await call(`/campaigns/${camp.id}`, "PUT", { ab: { subjectB: "B: {{vorname|Hallo}}" }, html_b: htmlB })).status).toBe(200);

    const start = await call(`/campaigns/${camp.id}/send`, "POST", { ab: { percent: 20, hours: 4, metric: "clicks" } });
    expect(await start.json()).toMatchObject({ status: "sending", recipients: 120 });
    const first = queue.take().flatMap((j) => j.messageIds);
    expect(first).toHaveLength(24); // 20 % von 120 = 24, je 12

    const provider = new RecordingMailProvider();
    await processSendJob(testEnv, { campaignId: camp.id, messageIds: first.slice(0, 24) }, provider);
    const bMails = provider.sent.filter((m) => m.subject.startsWith("B: "));
    expect(bMails).toHaveLength(12);
    expect(bMails.every((m) => m.html.includes("VORSCHAU-B"))).toBe(true);
    expect(provider.sent.filter((m) => m.subject.startsWith("Neues für")).every((m) => !m.html.includes("VORSCHAU-B"))).toBe(true);

    // Während des Tests: nicht „versendet“, Rest wartet.
    let prog = (await (await call(`/campaigns/${camp.id}/progress`)).json()) as { campaign: { status: string; ab_state: { phase: string } } };
    expect(prog.campaign).toMatchObject({ status: "sending", ab_state: { phase: "testing" } });
    await runCampaignTick(testEnv, new Date(Date.now() + 3600_000));
    expect(queue.take().filter((j) => j.campaignId === camp.id)).toHaveLength(0);

    // B wird dreimal geklickt → nach Ablauf gewinnt B.
    await env.DB.prepare(
      `UPDATE messages SET clicked_at = ? WHERE id IN (SELECT id FROM messages WHERE campaign_id = ? AND variant = 'b' LIMIT 3)`,
    )
      .bind(now, camp.id)
      .run();
    await runCampaignTick(testEnv, new Date(Date.now() + 5 * 3600_000));
    const rest = queue.take().filter((j) => j.campaignId === camp.id).flatMap((j) => j.messageIds);
    expect(rest).toHaveLength(96);
    const p2 = new RecordingMailProvider();
    for (let i = 0; i < rest.length; i += 40) await processSendJob(testEnv, { campaignId: camp.id, messageIds: rest.slice(i, i + 40) }, p2);
    expect(p2.sent).toHaveLength(96);
    expect(p2.sent.every((m) => m.subject.startsWith("B: ") && m.html.includes("VORSCHAU-B"))).toBe(true);

    prog = (await (await call(`/campaigns/${camp.id}/progress`)).json()) as typeof prog;
    expect(prog.campaign.status).toBe("sent");
    const stats = (await (await call(`/campaigns/${camp.id}/stats`)).json()) as {
      ab: { state: { phase: string; winner: string; reason: string; result: { b: { clicked: number } } }; live: { a: { sent: number } } };
    };
    expect(stats.ab.state).toMatchObject({ phase: "decided", winner: "b", result: { b: { clicked: 3 } } });
    expect(stats.ab.live.a.sent).toBe(12);
    // Zweite Entscheidung ist nicht möglich.
    expect((await call(`/campaigns/${camp.id}/ab/decide`, "POST", { winner: "a" })).status).toBe(409);
  });

  it("Entscheidung von Hand; zu knapp → A", async () => {
    const { call, queue, testEnv, camp, city, id } = await setup();
    const now = new Date().toISOString();
    await env.DB.batch(
      Array.from({ length: 100 }, (_, i) =>
        env.DB.prepare(`INSERT INTO contacts (id, email, status, city, created_at, updated_at) VALUES (?, ?, 'subscribed', ?, ?, ?)`).bind(
          id(`m${i}`),
          `${id(`m${i}`)}@example.test`,
          city,
          now,
          now,
        ),
      ),
    );
    await call(`/campaigns/${camp.id}`, "PUT", { ab: { subjectB: "Variante B", percent: 50, hours: 2 } });
    await call(`/campaigns/${camp.id}/send`, "POST", {});
    expect(queue.take().flatMap((j) => j.messageIds)).toHaveLength(50); // 50 % von 103 → je 25
    const r = await call(`/campaigns/${camp.id}/ab/decide`, "POST", { winner: "a" });
    expect(await r.json()).toMatchObject({ ok: true, state: { winner: "a", decidedBy: "team@example.test" } });
    const rest = queue.take().flatMap((j) => j.messageIds);
    expect(rest).toHaveLength(53);
    const subj = await env.DB.prepare(`SELECT subject, variant FROM messages WHERE id = ?`).bind(rest[52]).first<{ subject: string; variant: string | null }>();
    expect(subj).toEqual({ subject: "Neues für {{vorname|Sie}}", variant: null });
    void testEnv;
  });
});
