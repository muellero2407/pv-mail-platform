import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { waNextStatus, waPhoneCandidates, waWindowOpen } from "@pv/shared";
import { createApp } from "../src/app.js";
import type { Env } from "../src/env.js";
import { hmacSha256Hex } from "../src/leads/meta-ads.js";
import { insertContact } from "./helpers.js";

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
  if (!init?.method || init.method === "GET") return Response.json({ display_phone_number: "+49 9761 000000", verified_name: "Test GmbH", quality_rating: "GREEN" });
  return Response.json({ messaging_product: "whatsapp", contacts: [{ input: body?.to, wa_id: "x" }], messages: [{ id: `wamid.out-${sent.length}` }] });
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
    expect(body.checks.map((x) => [x.key, x.ok])).toEqual([["token", true], ["phone", true], ["waba", false], ["webhook", false]]);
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
