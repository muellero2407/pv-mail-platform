import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { computeScore, DEFAULT_SCORING, normalizeScoring, scoreLevel } from "@pv/shared";
import { createApp } from "../src/app.js";
import { insertEventStmt } from "../src/lib/events.js";
import { pointFor, runScoringTick } from "../src/scoring/engine.js";
import { intakeEvents } from "../src/automations/engine.js";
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

describe("Lead-Scoring: Regeln", () => {
  it("prüft Einstellungen und berechnet Stufen", () => {
    const s = normalizeScoring({ enabled: true, points: { lead: 500, click: "7" }, warm: 80, hot: 50, windowDays: 2 });
    expect(s.points.lead).toBe(100);
    expect(s.points.click).toBe(7);
    expect(s.points.open).toBe(DEFAULT_SCORING.points.open);
    expect(s.warm).toBe(49); // warm < hot erzwungen
    expect(s.windowDays).toBe(7);
    expect(computeScore({ lead: 1, unsubscribed: 3 }, DEFAULT_SCORING)).toBe(0); // nie negativ
    expect(scoreLevel(40, DEFAULT_SCORING)).toBe("hot");
    expect(scoreLevel(15, DEFAULT_SCORING)).toBe("warm");
    expect(scoreLevel(14, DEFAULT_SCORING)).toBe("cold");
  });

  it("zählt nur echte Aktionen, je E-Mail einmal", () => {
    const ev = (type: string, data: unknown, message_id: string | null = "m1") => ({ id: "e1", type, message_id, data: JSON.stringify(data) });
    expect(pointFor(ev("email.click", { link: 1, auto: true }))).toBeNull();
    expect(pointFor(ev("email.click", { link: 1, auto: false }))).toEqual({ rule: "click", key: "click:m1" });
    expect(pointFor(ev("email.open", { auto: false }))).toEqual({ rule: "open", key: "open:m1" });
    expect(pointFor(ev("lead.received", { leadId: "l1", isTest: true }))).toBeNull();
    expect(pointFor(ev("lead.received", { leadId: "l1" }))).toEqual({ rule: "lead", key: "lead:l1" });
    expect(pointFor(ev("contact.subscribed", { source: "hubspot_import" }))).toBeNull();
    expect(pointFor(ev("contact.interest", { interest: "Wärmepumpe" }))?.key).toBe("interest:m1:wärmepumpe");
  });
});

describe("Lead-Scoring: Takt", () => {
  it("vergibt Punkte, meldet „heiß“ und lässt Punkte verfallen", async () => {
    const app = createApp({ accessKeys: () => keys });
    const e = env as Env;
    const call = async (path: string, method = "GET", body?: unknown) =>
      app.request(`/api/admin${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, e);

    const u = crypto.randomUUID().slice(0, 8);
    const iso = new Date().toISOString();
    const hot = `hot-${u}`;
    const customer = `cust-${u}`;
    const msg = `msg-${u}`;
    const msg2 = `msg2-${u}`;
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO contacts (id, email, first_name, status, created_at, updated_at) VALUES (?, ?, 'Heiß', 'subscribed', ?, ?)`).bind(hot, `${hot}@example.test`, iso, iso),
      env.DB.prepare(`INSERT INTO contacts (id, email, first_name, status, created_at, updated_at) VALUES (?, ?, 'Kunde', 'subscribed', ?, ?)`).bind(customer, `${customer}@example.test`, iso, iso),
      env.DB.prepare(`INSERT INTO crm_deals (id, photovate_id, photovate_contact_id, contact_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`).bind(`deal-${u}`, `pv-${u}`, `pvc-${u}`, customer, iso, iso),
      env.DB.prepare(`INSERT INTO messages (id, channel, kind, contact_id, address, status, created_at, updated_at) VALUES (?, 'email', 'campaign', ?, ?, 'sent', ?, ?)`).bind(msg, hot, `${hot}@example.test`, iso, iso),
      env.DB.prepare(`INSERT INTO messages (id, channel, kind, contact_id, address, status, created_at, updated_at) VALUES (?, 'email', 'campaign', ?, ?, 'sent', ?, ?)`).bind(msg2, customer, `${customer}@example.test`, iso, iso),
    ]);
    const evs = (contactId: string, messageId: string) => [
      insertEventStmt(env.DB, { type: "lead.received", contactId, data: { leadId: `lead-${contactId}`, source: "landingpage" } }),
      insertEventStmt(env.DB, { type: "email.click", contactId, messageId, data: { link: 0, auto: false } }),
      insertEventStmt(env.DB, { type: "email.click", contactId, messageId, data: { link: 1, auto: false } }), // gleiche Mail → zählt nicht doppelt
      insertEventStmt(env.DB, { type: "email.click", contactId, messageId, data: { link: 2, auto: true } }),
      insertEventStmt(env.DB, { type: "contact.interest", contactId, messageId, data: { interest: "Wärmepumpe", link: 0 } }),
    ];
    await env.DB.batch([...evs(hot, msg), ...evs(customer, msg2)]);

    // Ausgeschaltet: nichts passiert.
    expect((await runScoringTick(e, new Date(Date.now() + 60_000))).intake).toBe(0);

    const put = await call("/scoring", "PUT", { settings: { ...DEFAULT_SCORING, enabled: true } });
    expect(put.status).toBe(200);
    const later = new Date(Date.now() + 60_000);
    for (let i = 0; i < 30; i++) {
      await runScoringTick(e, later);
      const r = await env.DB.prepare(`SELECT score FROM contacts WHERE id = ?`).bind(customer).first<{ score: number }>();
      if (r && r.score > 0) break;
    }
    const row = (id: string) => env.DB.prepare(`SELECT score, score_level, score_hot_at FROM contacts WHERE id = ?`).bind(id).first<{ score: number; score_level: string; score_hot_at: string | null }>();
    expect(await row(hot)).toMatchObject({ score: 45, score_level: "hot" }); // 30 + 5 + 10
    expect((await row(hot))!.score_hot_at).toBeTruthy();
    expect(await row(customer)).toMatchObject({ score: 45, score_level: "hot" });
    const hotEvents = await env.DB.prepare(`SELECT contact_id FROM events WHERE type = 'contact.score_hot' AND contact_id IN (?, ?)`).bind(hot, customer).all<{ contact_id: string }>();
    expect(hotEvents.results.map((x) => x.contact_id)).toEqual([hot]); // Kontakt mit Projekt: kein „heiß“

    // Automation mit Auslöser „Lead-Score: Kontakt wird heiß“ startet für den heißen Kontakt.
    const autoId = `auto-${u}`;
    const past = new Date(Date.now() - 3_600_000).toISOString();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO automations (id, name, trigger_type, trigger_config, definition, status, activated_at, created_at, updated_at)
         VALUES (?, 'Heiß', 'contact.score_hot', '{}', ?, 'active', ?, ?, ?)`,
      ).bind(autoId, JSON.stringify({ steps: [{ id: "s1", type: "end" }] }), past, past, past),
      env.DB.prepare(
        `INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('automation_cursor', ?, ?, 'test')
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      ).bind(past, past),
    ]);
    for (let i = 0; i < 30; i++) if ((await intakeEvents(e, later)) === 0) break;
    const runs = await env.DB.prepare(`SELECT contact_id, context FROM automation_runs WHERE automation_id = ?`).bind(autoId).all<{ contact_id: string; context: string }>();
    expect(runs.results.map((r) => r.contact_id)).toEqual([hot]);
    expect(JSON.parse(runs.results[0]!.context)).toMatchObject({ trigger: "contact.score_hot", score: 45 });
    await env.DB.prepare(`UPDATE automations SET status = 'paused' WHERE id = ?`).bind(autoId).run();

    // Zweiter Takt: keine Doppelzählung.
    await runScoringTick(e, later);
    expect((await row(hot))!.score).toBe(45);

    // Übersicht, Kontaktdetail, Kontaktliste.
    const ov = (await (await call("/scoring")).json()) as { counts: { hot: number }; top: { id: string }[] };
    expect(ov.counts.hot).toBeGreaterThanOrEqual(2);
    expect(ov.top.some((t) => t.id === hot)).toBe(true);
    const detail = (await (await call(`/crm/contacts/${hot}`)).json()) as { contact: { score: number }; scoring: { breakdown: { rule: string; points: number }[] } };
    expect(detail.contact.score).toBe(45);
    expect(detail.scoring.breakdown.map((b) => [b.rule, b.points])).toEqual([["lead", 30], ["interest", 10], ["click", 5]]);
    const list = (await (await call(`/crm/contacts?level=hot&sort=score&q=${u}`)).json()) as { items: { id: string }[] };
    expect(list.items.map((x) => x.id).sort()).toEqual([customer, hot].sort());

    // Geänderte Punktwerte wirken rückwirkend.
    await call("/scoring", "PUT", { settings: { ...DEFAULT_SCORING, enabled: true, points: { ...DEFAULT_SCORING.points, lead: 0 } } });
    for (let i = 0; i < 30; i++) {
      await runScoringTick(e, later);
      if ((await row(hot))!.score === 15) break;
    }
    expect(await row(hot)).toMatchObject({ score: 15, score_level: "warm", score_hot_at: null });

    // Verfall nach dem Zeitfenster (90 Tage).
    const farLater = new Date(Date.now() + 100 * 86_400_000);
    for (let i = 0; i < 30; i++) {
      await runScoringTick(e, farLater);
      if ((await row(hot))!.score === 0) break;
    }
    expect(await row(hot)).toMatchObject({ score: 0, score_level: "cold" });
    await call("/scoring", "PUT", { settings: { ...DEFAULT_SCORING, enabled: false } });
  });
});
