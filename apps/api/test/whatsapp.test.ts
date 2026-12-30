import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { waNextStatus, waPhoneCandidates, waWindowOpen } from "@pv/shared";
import { createApp } from "../src/app.js";
import type { Env } from "../src/env.js";
import { hmacSha256Hex } from "../src/leads/meta-ads.js";
import { RecordingMailProvider, insertContact } from "./helpers.js";
import { runWhatsAppAutoTick } from "../src/whatsapp/icebreakers.js";
import { runWhatsAppNotifyTick } from "../src/whatsapp/notify.js";

const SECRET = "wa-app-secret-xyz";
const PHONE_ID = "106540352242922";
const waEnv = {
  ...env,
  WHATSAPP_APP_SECRET: SECRET,
  WHATSAPP_VERIFY_TOKEN: "wa-pruefwort",
  WHATSAPP_PHONE_NUMBER_ID: PHONE_ID,
  WHATSAPP_BUSINESS_ACCOUNT_ID: "102290129340398",
  WHATSAPP_ACCESS_TOKEN: "test-token",
} as Env;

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

const sent: { url: string; body: unknown }[] = [];
const fakeGraph = async (url: string, init?: RequestInit) => {
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  sent.push({ url, body });
  if (body?.status === "read") return Response.json({ success: true });
  if (url.includes("/message_templates")) {
    if (url.includes("/99999/")) return Response.json({ error: { message: "Unsupported get request.", code: 100 } }, { status: 400 });
    return Response.json({ data: [{ name: "hallo", language: "de", status: "APPROVED", category: "UTILITY" }] });
  }
  if (url.includes("/subscribed_apps"))
    return init?.method === "POST" ? Response.json({ success: true }) : Response.json({ data: [{ whatsapp_business_api_data: { id: "777", name: "Superchat" } }] });
  if (url.includes("/debug_token"))
    return Response.json({
      data: {
        app_id: "12345",
        is_valid: true,
        scopes: ["business_management", "whatsapp_business_management", "whatsapp_business_messaging"],
        granular_scopes: [{ scope: "whatsapp_business_management", target_ids: ["55555"] }],
      },
    });
  if (url.includes("fields=health_status"))
    return Response.json({
      health_status: {
        can_send_message: "BLOCKED",
        entities: [
          { entity_type: "PHONE_NUMBER", id: PHONE_ID, can_send_message: "AVAILABLE" },
          { entity_type: "WABA", id: "102290129340398", can_send_message: "BLOCKED", errors: [{ error_code: 141010, error_description: "Kein Zahlungsmittel", possible_solution: "Zahlungsmethode hinzufügen" }] },
        ],
      },
      id: PHONE_ID,
    });
  if (url.includes("fields=name,ownership_type")) return Response.json({ id: "102290129340398", name: "Test", ownership_type: "ON_BEHALF_OF", account_review_status: "APPROVED", business_verification_status: "VERIFIED" });
  if (url.includes("fields=primary_funding_id")) return Response.json({ id: "102290129340398" });
  if (url.includes("/conversational_automation")) return Response.json({ success: true });
  if (url.includes("fields=conversational_automation"))
    return Response.json({ conversational_automation: { prompts: ["Alt"], commands: [{ command_name: "hilfe", command_description: "Hilfe" }] }, id: PHONE_ID });
  if (!init?.method || init.method === "GET") return Response.json({ display_phone_number: "+49 9761 000000", verified_name: "Test GmbH", quality_rating: "GREEN" });
  return Response.json({ messaging_product: "whatsapp", contacts: [{ input: body?.to, wa_id: "x" }], messages: [{ id: `wamid.out-${crypto.randomUUID()}` }] });
};
const app = createApp({ accessKeys: () => keys, whatsappFetch: fakeGraph });
const uid = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);

async function post(payload: unknown, secret = SECRET) {
  const raw = JSON.stringify(payload);
  const sig = await hmacSha256Hex(secret, new TextEncoder().encode(raw));
  return app.request("/webhooks/whatsapp", { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${sig}` }, body: raw }, waEnv);
}
const admin = async (path: string, method = "GET", body?: unknown) =>
  app.request(`/api/admin/whatsapp${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, waEnv);

function inbound(o: { userId: string; phone: string; wamid: string; text: string; ts?: number }) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "102290129340398",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "15550783881", phone_number_id: PHONE_ID },
              contacts: [{ profile: { name: "Erika M." }, wa_id: o.phone, user_id: o.userId }],
              messages: [{ from: o.phone, from_user_id: o.userId, id: o.wamid, timestamp: String(o.ts ?? Math.floor(Date.now() / 1000)), type: "text", text: { body: o.text } }],
            },
          },
        ],
      },
    ],
  };
}

describe("WhatsApp – Regeln", () => {
  it("Fenster, Status-Fortschritt und Schreibweisen", () => {
    expect(waWindowOpen(new Date(Date.now() - 3600_000).toISOString())).toBe(true);
    expect(waWindowOpen(new Date(Date.now() - 25 * 3600_000).toISOString())).toBe(false);
    expect(waWindowOpen(null)).toBe(false);
    expect(waNextStatus("sent", "delivered")).toBe("delivered");
    expect(waNextStatus("read", "delivered")).toBe("read");
    expect(waNextStatus("sent", "failed")).toBe("failed");
    expect(waNextStatus("failed", "read")).toBe("failed");
    expect(waPhoneCandidates("+491701234567")).toEqual(expect.arrayContaining(["+491701234567", "01701234567", "00491701234567"]));
  });
});

describe("WhatsApp – Webhook und Postfach", () => {
  it("prüft den Webhook-Aufruf", async () => {
    const ok = await app.request("/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wa-pruefwort&hub.challenge=12345", {}, waEnv);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("12345");
    const bad = await app.request("/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=falsch&hub.challenge=1", {}, waEnv);
    expect(bad.status).toBe(403);
    const sig = await post(inbound({ userId: "DE.x", phone: "491700000000", wamid: "w-x", text: "x" }), "falsches-geheimnis");
    expect(sig.status).toBe(403);
  });

  it("legt Gespräch an, ordnet den Kontakt per Telefonnummer zu, antwortet und verfolgt den Status", async () => {
    const id = `wa-${uid()}`;
    const digits = `49170${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
    await insertContact(id, `${id}@example.test`, "none");
    await env.DB.prepare(`UPDATE contacts SET phone = ?, first_name = 'Erika' WHERE id = ?`).bind(`0${digits.slice(2)}`, id).run();
    const userId = `DE.${uid()}`;
    const wamid = `wamid.in-${uid()}`;

    expect((await post(inbound({ userId, phone: digits, wamid, text: "Hallo, ich hätte gern ein Angebot." }))).status).toBe(200);
    // Doppelzustellung wird ignoriert
    const again = (await (await post(inbound({ userId, phone: digits, wamid, text: "Hallo, ich hätte gern ein Angebot." }))).json()) as { stored: number };
    expect(again.stored).toBe(0);

    const list = (await (await admin("/threads?filter=unread")).json()) as { threads: { id: string; contact_id: string; unread: number; windowOpen: boolean; wa_phone: string }[] };
    const t = list.threads.find((x) => x.contact_id === id)!;
    expect(t).toBeTruthy();
    expect(t.unread).toBe(1);
    expect(t.windowOpen).toBe(true);
    expect(t.wa_phone).toBe(`+${digits}`);

    sent.length = 0;
    const detail = (await (await admin(`/threads/${t.id}`)).json()) as { messages: { direction: string; body: string }[] };
    expect(detail.messages[0]!.body).toContain("Angebot");
    expect(sent.some((s) => (s.body as { status?: string }).status === "read")).toBe(true);

    const reply = await admin(`/threads/${t.id}/reply`, "POST", { text: "Gern! Wann passt ein Rückruf?" });
    expect(reply.status).toBe(200);
    const out = sent.find((s) => (s.body as { type?: string }).type === "text")!;
    expect(out.url).toBe(`https://graph.facebook.com/v27.0/${PHONE_ID}/messages`);
    expect(out.body).toMatchObject({ messaging_product: "whatsapp", to: `+${digits}`, text: { body: "Gern! Wann passt ein Rückruf?" } });
    expect(out.body).not.toHaveProperty("messaging_account_id");

    // Mit eingetragenem Messaging-Konto geht die ID im Body mit.
    expect((await admin("/settings", "PUT", { messagingAccountId: "abc" })).status).toBe(400);
    expect((await admin("/settings", "PUT", { messagingAccountId: "123456789012" })).status).toBe(200);
    sent.length = 0;
    expect((await admin(`/threads/${t.id}/reply`, "POST", { text: "Zweite Antwort" })).status).toBe(200);
    expect(sent.find((s) => (s.body as { type?: string }).type === "text")!.body).toMatchObject({ messaging_account_id: "123456789012" });
    await admin("/settings", "PUT", { messagingAccountId: "" });

    const outRow = await env.DB.prepare(`SELECT wamid, status FROM wa_messages WHERE thread_id = ? AND direction = 'out'`).bind(t.id).first<{ wamid: string; status: string }>();
    const status = (s: string, extra: object = {}) => ({
      object: "whatsapp_business_account",
      entry: [{ id: "1", changes: [{ field: "messages", value: { metadata: { phone_number_id: PHONE_ID }, statuses: [{ id: outRow!.wamid, status: s, timestamp: "1766660000", ...extra }] } }] }],
    });
    await post(status("delivered"));
    await post(status("sent")); // kommt verspätet – darf nicht zurückstufen
    const st = await env.DB.prepare(`SELECT status FROM wa_messages WHERE wamid = ?`).bind(outRow!.wamid).first<{ status: string }>();
    expect(st!.status).toBe("delivered");

    // Verlauf im Kontaktfenster zeigt die Nachrichten
    const tl = (await (await app.request(`/api/admin/crm/contacts/${id}/timeline`, { headers: await auth() }, waEnv)).json()) as { items: { kind: string }[] };
    expect(tl.items.map((i) => i.kind)).toEqual(expect.arrayContaining(["whatsapp.in", "whatsapp.out"]));

    // Erledigt / Kontakt lösen
    expect((await admin(`/threads/${t.id}`, "PUT", { status: "done", contactId: null })).status).toBe(200);
    const row = await env.DB.prepare(`SELECT status, contact_id, contact_manual FROM wa_threads WHERE id = ?`).bind(t.id).first<{ status: string; contact_id: string | null; contact_manual: number }>();
    expect(row).toEqual({ status: "done", contact_id: null, contact_manual: 1 });
  });

  it("lehnt Antworten außerhalb des 24-Stunden-Fensters ab", async () => {
    const userId = `DE.${uid()}`;
    const old = Math.floor((Date.now() - 30 * 3600_000) / 1000);
    await post(inbound({ userId, phone: `49151${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`, wamid: `wamid.old-${uid()}`, text: "alt", ts: old }));
    const t = await env.DB.prepare(`SELECT id FROM wa_threads WHERE wa_user_id = ?`).bind(userId).first<{ id: string }>();
    const res = await admin(`/threads/${t!.id}/reply`, "POST", { text: "Hallo" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("window_closed");
  });

  it("Verbindungsprüfung liest die Vorlagen", async () => {
    const res = (await (await admin("/status/test", "POST")).json()) as { ok: boolean; approved: number };
    expect(res).toMatchObject({ ok: true, approved: 1 });
  });

  it("Verbindungsprüfung nennt die freigegebenen Konten, wenn die Konto-ID nicht passt", async () => {
    const res = await app.request("/api/admin/whatsapp/status/test", { method: "POST", headers: await auth() }, { ...waEnv, WHATSAPP_BUSINESS_ACCOUNT_ID: "99999" });
    const body = (await res.json()) as { ok: boolean; wabaIds: string[]; checks: { key: string; ok: boolean | null; detail: string }[] };
    expect(body.ok).toBe(false);
    expect(body.wabaIds).toEqual(["55555"]);
    expect(body.checks.map((x) => [x.key, x.ok]).slice(0, 4)).toEqual([["token", true], ["phone", true], ["waba", false], ["webhook", false]]);
    expect(body.checks[2]!.detail).toContain("nicht für 99999");
    expect(JSON.stringify(body)).not.toContain(String(waEnv.WHATSAPP_ACCESS_TOKEN));
  });

  it("App beim WhatsApp-Konto anmelden nur mit Bestätigung", async () => {
    expect((await admin("/status/subscribe", "POST", {})).status).toBe(400);
    const res = await admin("/status/subscribe", "POST", { confirm: true });
    expect(await res.json()).toMatchObject({ ok: true });
    expect(sent.some((x) => x.url.endsWith("/subscribed_apps") && x.body === null)).toBe(true);
  });
});

describe("WhatsApp – Zuständigkeit", () => {
  it("weist Gespräche zu, filtert „Meine“ und benachrichtigt die zuständige Person", async () => {
    const mails = new RecordingMailProvider();
    const app2 = createApp({ accessKeys: () => keys, whatsappFetch: fakeGraph, mailProvider: () => mails });
    const call = async (path: string, method = "GET", body?: unknown) =>
      app2.request(`/api/admin/whatsapp${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, waEnv);
    const now = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO admin_users (email, name, role, active, created_at, updated_at) VALUES ('team@example.test', 'Team', 'admin', 1, ?, ?)`).bind(now, now),
      env.DB.prepare(`INSERT INTO admin_users (email, name, role, active, created_at, updated_at) VALUES ('service@example.test', 'Sabine Service', 'sales', 1, ?, ?)`).bind(now, now),
      env.DB.prepare(`INSERT INTO admin_users (email, name, role, active, created_at, updated_at) VALUES ('weg@example.test', 'Weg', 'sales', 0, ?, ?)`).bind(now, now),
    ]);
    try {
      const userId = `DE.zu${uid()}`;
      await post(inbound({ userId, phone: `49170${Math.floor(Math.random() * 1e7)}`, wamid: `wamid.zu-${uid()}`, text: "Mein Wechselrichter zeigt einen Fehler" }));
      const t = await env.DB.prepare(`SELECT id FROM wa_threads WHERE wa_user_id = ?`).bind(userId).first<{ id: string }>();

      const list = (await (await call("/threads?filter=unassigned")).json()) as { threads: { id: string }[]; team: { email: string }[] };
      expect(list.threads.some((x) => x.id === t!.id)).toBe(true);
      expect(list.team.map((m) => m.email).sort()).toEqual(["service@example.test", "team@example.test"]);

      expect((await call(`/threads/${t!.id}`, "PUT", { assignedTo: "weg@example.test" })).status).toBe(400);
      expect((await call(`/threads/${t!.id}`, "PUT", { assignedTo: "Service@Example.test" })).status).toBe(200);
      expect(mails.sent).toHaveLength(1);
      expect(mails.sent[0]!.to).toBe("service@example.test");
      expect(mails.sent[0]!.subject).toContain("wurde Ihnen zugewiesen");
      expect(mails.sent[0]!.text).toContain(`/#/whatsapp/${t!.id}`);
      expect(mails.sent[0]!.text).toContain("Zugewiesen von: Team");

      // gleiche Zuweisung noch einmal → keine zweite Mail; sich selbst zuweisen → keine Mail
      await call(`/threads/${t!.id}`, "PUT", { assignedTo: "service@example.test" });
      await call(`/threads/${t!.id}`, "PUT", { assignedTo: "team@example.test" });
      expect(mails.sent).toHaveLength(1);
      const mine = (await (await call("/threads?filter=mine")).json()) as { threads: { id: string; assigned_to: string }[]; mineOpen: number };
      expect(mine.threads.find((x) => x.id === t!.id)?.assigned_to).toBe("team@example.test");
      expect(mine.mineOpen).toBeGreaterThanOrEqual(1);

      await call(`/threads/${t!.id}`, "PUT", { assignedTo: null });
      const row = await env.DB.prepare(`SELECT assigned_to, assigned_by FROM wa_threads WHERE id = ?`).bind(t!.id).first<{ assigned_to: string | null; assigned_by: string | null }>();
      expect(row).toEqual({ assigned_to: null, assigned_by: null });
      const ev = await env.DB.prepare(`SELECT COUNT(*) AS n FROM events WHERE type = 'whatsapp.assigned' AND json_extract(data, '$.threadId') = ?`).bind(t!.id).first<{ n: number }>();
      expect(ev!.n).toBe(3);
    } finally {
      await env.DB.prepare(`DELETE FROM admin_users`).run();
    }
  });
});

describe("WhatsApp – Mail bei neuer Nachricht", () => {
  it("benachrichtigt die zuständige Person gedrosselt und nur, wenn sie es eingeschaltet hat", async () => {
    const mails = new RecordingMailProvider();
    const tick = (offsetMin: number) => runWhatsAppNotifyTick(waEnv, { provider: mails, now: new Date(Date.now() + offsetMin * 60_000) });
    await env.DB.prepare(`DELETE FROM settings WHERE key = 'wa_notify_cursor'`).run();
    await tick(0); // erster Lauf: nur Lesemarke

    const userId = `DE.nm${uid()}`;
    const phone = `49171${Math.floor(Math.random() * 1e7)}`;
    await post(inbound({ userId, phone, wamid: `wamid.nm-${uid()}`, text: "Ist jemand da?" }));
    const t = await env.DB.prepare(`SELECT id FROM wa_threads WHERE wa_user_id = ?`).bind(userId).first<{ id: string }>();
    await env.DB.prepare(`UPDATE wa_threads SET assigned_to = 'kollege@example.test' WHERE id = ?`).bind(t!.id).run();

    expect(await runWhatsAppNotifyTick(waEnv, { provider: mails })).toBe(0); // noch zu frisch
    expect(await tick(2)).toBe(1);
    expect(mails.sent[0]!.to).toBe("kollege@example.test");
    expect(mails.sent[0]!.subject).toBe("WhatsApp: neue Nachricht von Erika M.");
    expect(mails.sent[0]!.text).toContain("Ist jemand da?");
    expect(mails.sent[0]!.text).toContain(`/#/whatsapp/${t!.id}`);

    // weitere Nachricht kurz danach → gedrosselt
    await post(inbound({ userId, phone, wamid: `wamid.nm-${uid()}`, text: "Hallo?" }));
    expect(await tick(3)).toBe(0);

    // Person bestellt ab → auch nach der Sperrzeit keine Mail
    await env.DB.prepare(`INSERT INTO settings (key, value, updated_at) VALUES ('user_prefs', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .bind(JSON.stringify({ "kollege@example.test": { waAssignedMail: true, waMessageMail: false } }), new Date().toISOString())
      .run();
    await post(inbound({ userId, phone, wamid: `wamid.nm-${uid()}`, text: "Noch eine Frage" }));
    expect(await tick(40)).toBe(0);

    // gelesen (unread = 0) → keine Mail
    await env.DB.prepare(`DELETE FROM settings WHERE key = 'user_prefs'`).run();
    await post(inbound({ userId, phone, wamid: `wamid.nm-${uid()}`, text: "Letzte Frage" }));
    await env.DB.prepare(`UPDATE wa_threads SET unread = 0 WHERE id = ?`).bind(t!.id).run();
    expect(await tick(80)).toBe(0);
    expect(mails.sent).toHaveLength(1);
  });

  it("jede Person stellt ihre eigenen Benachrichtigungen ein", async () => {
    const me = async (method = "GET", body?: unknown) =>
      app.request("/api/admin/me/preferences", { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, waEnv);
    expect(await (await me()).json()).toMatchObject({ email: "team@example.test", prefs: { waAssignedMail: true, waMessageMail: true } });
    const r = await me("PUT", { waMessageMail: false });
    expect(r.status).toBe(200);
    expect(await (await me()).json()).toMatchObject({ prefs: { waAssignedMail: true, waMessageMail: false } });
    await env.DB.prepare(`DELETE FROM settings WHERE key = 'user_prefs'`).run();
  });
});

describe("WhatsApp – Sendeerlaubnis", () => {
  it("Verbindungsprüfung zeigt Sendestatus, Eigentum und Zahlungsmethode", async () => {
    const r = (await (await admin("/status/test", "POST")).json()) as { ok: boolean; checks: { key: string; ok: boolean | null; detail: string }[] };
    const by = (k: string) => r.checks.find((x) => x.key === k)!;
    expect(by("health").ok).toBe(false);
    expect(by("health").detail).toContain("Fehler 141010: Kein Zahlungsmittel – Lösung laut Meta: Zahlungsmethode hinzufügen");
    expect(by("owner").ok).toBe(false);
    expect(by("owner").detail).toContain("IM AUFTRAG");
    expect(by("funding").ok).toBe(false);
    expect(r.ok).toBe(true); // Verbindung selbst steht
  });
});

describe("WhatsApp – Eisbrecher", () => {
  it("prüft, überträgt an Meta und reagiert auf angetippte Eisbrecher", async () => {
    const bad = await admin("/icebreakers", "PUT", { items: [{ text: "PV-Anlage ☀️", reply: "x" }] });
    expect(bad.status).toBe(400);

    sent.length = 0;
    const ok = await admin("/icebreakers", "PUT", {
      afterHoursNote: "Wir melden uns am nächsten Werktag.",
      items: [
        { text: "Ich interessiere mich für eine PV-Anlage", reply: "Danke! Ein Berater meldet sich.", createLead: true, interest: "Photovoltaik", notify: true, notifyTo: "vertrieb@example.test" },
        { text: "Frage zu meiner Anlage", reply: "", createLead: false, notify: false },
      ],
    });
    expect(ok.status).toBe(200);
    const push = sent.find((x) => x.url.endsWith("/conversational_automation"));
    expect(push?.body).toEqual({ prompts: ["Ich interessiere mich für eine PV-Anlage", "Frage zu meiner Anlage"], commands: [{ command_name: "hilfe", command_description: "Hilfe" }] });
    const got = (await (await admin("/icebreakers")).json()) as { settings: { items: unknown[] }; live: string[] };
    expect(got.settings.items).toHaveLength(2);

    const mail = new RecordingMailProvider();
    const tick = (now: Date) => runWhatsAppAutoTick(waEnv, { fetch: fakeGraph, provider: mail, now });
    await tick(new Date()); // erster Lauf: Lesemarke setzen, alte Nachrichten lösen nichts aus

    const userId = `DE.${uid()}`;
    const phone = `49160${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
    await post(inbound({ userId, phone, wamid: `wamid.ib-${uid()}`, text: "  ich interessiere mich für eine PV-Anlage " }));
    await post(inbound({ userId, phone, wamid: `wamid.ib-${uid()}`, text: "Und noch eine Frage" }));
    sent.length = 0;
    expect(await tick(new Date("2026-12-26T11:00:00Z"))).toBe(1); // Samstag → Zusatz

    const thread = await env.DB.prepare(`SELECT id, contact_id, topic FROM wa_threads WHERE wa_user_id = ?`).bind(userId).first<{ id: string; contact_id: string; topic: string }>();
    expect(thread!.topic).toBe("Ich interessiere mich für eine PV-Anlage");
    expect(thread!.contact_id).toBeTruthy();
    const leads = await env.DB.prepare(`SELECT source, contact_id, form_name FROM leads WHERE contact_id = ?`).bind(thread!.contact_id).all<{ source: string; form_name: string }>();
    expect(leads.results).toHaveLength(1);
    expect(leads.results[0]!.source).toBe("whatsapp");
    const contact = await env.DB.prepare(`SELECT phone, first_name, last_name, status FROM contacts WHERE id = ?`).bind(thread!.contact_id).first<{ phone: string; first_name: string; last_name: string; status: string }>();
    expect(contact).toMatchObject({ phone: `+${phone}`, first_name: "Erika", last_name: "M.", status: "none" });
    const tag = await env.DB.prepare(`SELECT 1 AS x FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.contact_id = ? AND t.name = 'Interesse: Photovoltaik'`).bind(thread!.contact_id).first();
    expect(tag).toBeTruthy();
    expect(mail.sent.map((m) => m.to)).toEqual(["vertrieb@example.test"]);
    const reply = sent.find((x) => (x.body as { type?: string })?.type === "text");
    expect((reply!.body as { text: { body: string } }).text.body).toBe("Danke! Ein Berater meldet sich.\n\nWir melden uns am nächsten Werktag.");
    const out = await env.DB.prepare(`SELECT sent_by, status FROM wa_messages WHERE thread_id = ? AND direction = 'out'`).bind(thread!.id).first<{ sent_by: string; status: string }>();
    expect(out).toMatchObject({ sent_by: "automatisch", status: "accepted" });

    // Nochmal angetippt: keine zweite Anfrage/Benachrichtigung, Antwort ohne Zusatz (Dienstag 11 Uhr)
    await post(inbound({ userId, phone, wamid: `wamid.ib-${uid()}`, text: "Ich interessiere mich für eine PV-Anlage" }));
    sent.length = 0;
    expect(await tick(new Date("2026-12-22T10:00:00Z"))).toBe(1);
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM leads WHERE contact_id = ?`).bind(thread!.contact_id).first<{ n: number }>();
    expect(n!.n).toBe(1);
    expect(mail.sent).toHaveLength(1);
    const reply2 = sent.find((x) => (x.body as { type?: string })?.type === "text");
    expect((reply2!.body as { text: { body: string } }).text.body).toBe("Danke! Ein Berater meldet sich.");

    // Eisbrecher ohne Antwort und ohne Anfrage: nur Thema
    await post(inbound({ userId, phone, wamid: `wamid.ib-${uid()}`, text: "Frage zu meiner Anlage" }));
    sent.length = 0;
    expect(await tick(new Date("2026-12-22T10:05:00Z"))).toBe(1);
    expect(sent.filter((x) => (x.body as { type?: string })?.type === "text")).toHaveLength(0);

    await env.DB.prepare(`DELETE FROM settings WHERE key IN ('wa_icebreakers', 'wa_auto_cursor')`).run();
  });
});
