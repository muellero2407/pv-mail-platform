import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { Env } from "../src/env.js";
import { hmacSha256Hex } from "../src/leads/meta-ads.js";
import { runWhatsAppMediaTick } from "../src/whatsapp/media.js";
import { removeContacts } from "../src/crm/writeback.js";
import { insertContact } from "./helpers.js";

const SECRET = "wa-media-secret";
const PHONE_ID = "106540352242922";
const waEnv = { ...env, WHATSAPP_APP_SECRET: SECRET, WHATSAPP_PHONE_NUMBER_ID: PHONE_ID, WHATSAPP_ACCESS_TOKEN: "test-token" } as Env;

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

const IMG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6, 7, 8]);
async function hexsha(bytes: Uint8Array) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function b64sha(bytes: Uint8Array) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return btoa(String.fromCharCode(...d));
}
const calls: { url: string; auth: string | null }[] = [];
const files: Record<string, { mime: string; bytes: Uint8Array; size?: number }> = {};
const fakeGraph = async (url: string, init?: RequestInit) => {
  calls.push({ url, auth: new Headers(init?.headers).get("authorization") });
  const dl = /https:\/\/lookaside\.example\.test\/(\w+)/.exec(url);
  if (dl) {
    const f = files[dl[1]!];
    return f ? new Response(f.bytes, { headers: { "content-type": f.mime } }) : new Response("nope", { status: 404 });
  }
  const m = /graph\.facebook\.com\/v[\d.]+\/(\w+)\?phone_number_id=/.exec(url);
  if (m) {
    const f = files[m[1]!];
    if (!f) return Response.json({ error: { message: "not found", code: 100 } }, { status: 400 });
    return Response.json({
      messaging_product: "whatsapp",
      url: `https://lookaside.example.test/${m[1]}`,
      mime_type: f.mime,
      sha256: await hexsha(f.bytes), // Meta liefert beim Abruf Hex (im Webhook Base64)
      file_size: String(f.size ?? f.bytes.byteLength),
      id: m[1],
    });
  }
  return Response.json({ success: true });
};
const app = createApp({ accessKeys: () => keys, whatsappFetch: fakeGraph });
const uid = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);

async function post(msg: Record<string, unknown>, userId: string, phone: string) {
  const raw = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "1",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { phone_number_id: PHONE_ID },
              contacts: [{ profile: { name: "Erika" }, wa_id: phone, user_id: userId }],
              messages: [{ from: phone, from_user_id: userId, timestamp: String(Math.floor(Date.now() / 1000)), ...msg }],
            },
          },
        ],
      },
    ],
  });
  const sig = await hmacSha256Hex(SECRET, new TextEncoder().encode(raw));
  return app.request("/webhooks/whatsapp", { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${sig}` }, body: raw }, waEnv);
}

describe("WhatsApp – Dateien", () => {
  it("holt Bilder ab, speichert sie privat, liefert sie aus und löscht sie nach der Frist bzw. mit dem Kontakt", async () => {
    const contactId = `wm-${uid()}`;
    const digits = `49171${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
    await insertContact(contactId, `${contactId}@example.test`, "none");
    await env.DB.prepare(`UPDATE contacts SET phone = ? WHERE id = ?`).bind(`+${digits}`, contactId).run();
    const userId = `DE.${uid()}`;
    const imgId = `m${uid()}`;
    const bigId = `m${uid()}`;
    const exeId = `m${uid()}`;
    files[imgId] = { mime: "image/jpeg", bytes: IMG };
    files[bigId] = { mime: "video/mp4", bytes: new Uint8Array(4), size: 30 * 1024 * 1024 };

    expect((await post({ id: `wamid.${uid()}`, type: "image", image: { id: imgId, mime_type: "image/jpeg", sha256: await b64sha(IMG), caption: "Zählerschrank" } }, userId, digits)).status).toBe(200);
    await post({ id: `wamid.${uid()}`, type: "video", video: { id: bigId, mime_type: "video/mp4" } }, userId, digits);
    await post({ id: `wamid.${uid()}`, type: "document", document: { id: exeId, mime_type: "application/x-msdownload", filename: "virus.exe" } }, userId, digits);

    const rows = async () =>
      (
        await env.DB.prepare(
          `SELECT m.id, m.thread_id, m.body, m.media_id, m.media_status, m.media_key, m.media_size FROM wa_messages m JOIN wa_threads t ON t.id = m.thread_id WHERE t.wa_user_id = ? ORDER BY m.rowid`,
        )
          .bind(userId)
          .all<{ id: string; thread_id: string; body: string; media_id: string; media_status: string; media_key: string | null; media_size: number | null }>()
      ).results;
    let r = await rows();
    expect(r.map((x) => x.media_status)).toEqual(["pending", "pending", "unsupported"]);
    expect(r[0]!.body).toBe("📷 Bild: Zählerschrank");
    expect(r[2]!.body).toBe("📄 Dokument: virus.exe");

    calls.length = 0;
    const res = await runWhatsAppMediaTick(waEnv, { fetchFn: fakeGraph });
    expect(res.stored).toBe(1);
    // Token geht an Graph und an die Download-Adresse
    expect(calls.every((c) => c.auth === "Bearer test-token")).toBe(true);
    r = await rows();
    expect(r[0]!.media_status).toBe("stored");
    expect(r[0]!.media_key).toBe(`wa/${r[0]!.thread_id}/${r[0]!.id}.jpg`);
    expect(r[1]!.media_status).toBe("too_large");
    const obj = await waEnv.WA_MEDIA!.get(r[0]!.media_key!);
    expect(new Uint8Array(await obj!.arrayBuffer())).toEqual(IMG);

    // Auslieferung nur angemeldet, mit Schutz-Headern; Range für Teilabrufe
    const h = await auth();
    const got = await app.request(`/api/admin/whatsapp/media/${r[0]!.id}`, { headers: h }, waEnv);
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("image/jpeg");
    expect(got.headers.get("x-content-type-options")).toBe("nosniff");
    expect(got.headers.get("content-security-policy")).toContain("sandbox");
    // Sprechender Dateiname: Kontaktname (ohne Namen: Profilname/Telefon), Eingang in dt. Zeit, Art
    expect(got.headers.get("content-disposition")).toMatch(/^inline; filename="Erika_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}_Bild\.jpg"/);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(IMG);
    const part = await app.request(`/api/admin/whatsapp/media/${r[0]!.id}`, { headers: { ...h, range: "bytes=2-5" } }, waEnv);
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 2-5/${IMG.length}`);
    expect((await app.request(`/api/admin/whatsapp/media/${r[0]!.id}`, {}, waEnv)).status).not.toBe(200);
    expect((await app.request(`/api/admin/whatsapp/media/${r[1]!.id}`, { headers: h }, waEnv)).status).toBe(404);

    // Gespräch liefert Art + Hinweis
    const detail = (await (await app.request(`/api/admin/whatsapp/threads/${r[0]!.thread_id}`, { headers: h }, waEnv)).json()) as {
      messages: { id: string; mediaKind: string | null; mediaNote: string | null }[];
    };
    expect(detail.messages.find((m) => m.id === r[0]!.id)?.mediaKind).toBe("image");
    expect(detail.messages.find((m) => m.id === r[1]!.id)?.mediaNote).toContain("zu groß");
    const cf = (await (await app.request(`/api/admin/whatsapp/contacts/${contactId}`, { headers: h }, waEnv)).json()) as { files: { id: string }[] };
    expect(cf.files.map((f) => f.id)).toEqual([r[0]!.id]);

    // Aufbewahrungsfrist: nach 400 Tagen gelöscht (Nachricht bleibt)
    await runWhatsAppMediaTick(waEnv, { fetchFn: fakeGraph, now: new Date(Date.now() + 400 * 86_400_000) });
    r = await rows();
    expect(r[0]!.media_status).toBe("deleted");
    expect(await waEnv.WA_MEDIA!.get(`wa/${r[0]!.thread_id}/${r[0]!.id}.jpg`)).toBeNull();

    // Neues Bild, dann Kontakt löschen → Datei wird mit entfernt
    const img2 = `m${uid()}`;
    files[img2] = { mime: "image/png", bytes: IMG };
    await post({ id: `wamid.${uid()}`, type: "image", image: { id: img2, mime_type: "image/png" } }, userId, digits);
    await runWhatsAppMediaTick(waEnv, { fetchFn: fakeGraph });
    r = await rows();
    const last = r[r.length - 1]!;
    expect(last.media_status).toBe("stored");
    await removeContacts(env.DB, [contactId], "team@example.test", new Date().toISOString());
    await runWhatsAppMediaTick(waEnv, { fetchFn: fakeGraph });
    const after = await env.DB.prepare(`SELECT media_status, media_key FROM wa_messages WHERE id = ?`).bind(last.id).first<{ media_status: string; media_key: string | null }>();
    expect(after).toEqual({ media_status: "deleted", media_key: null });
    expect(await waEnv.WA_MEDIA!.get(last.media_key!)).toBeNull();
  });

  it("gibt nach Fehlern auf und markiert alte Medien als abgelaufen", async () => {
    const userId = `DE.${uid()}`;
    const phone = `49172${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
    const gone = `m${uid()}`; // unbekannt bei Meta → 400 → sofort failed
    await post({ id: `wamid.${uid()}`, type: "audio", audio: { id: gone, mime_type: "audio/ogg; codecs=opus", voice: true } }, userId, phone);
    await runWhatsAppMediaTick(waEnv, { fetchFn: fakeGraph });
    const row = await env.DB.prepare(`SELECT m.media_status, m.media_error FROM wa_messages m JOIN wa_threads t ON t.id = m.thread_id WHERE t.wa_user_id = ?`)
      .bind(userId)
      .first<{ media_status: string; media_error: string }>();
    expect(row?.media_status).toBe("failed");

    const old = `m${uid()}`;
    files[old] = { mime: "image/jpeg", bytes: IMG };
    const u2 = `DE.${uid()}`;
    await post({ id: `wamid.${uid()}`, type: "image", image: { id: old, mime_type: "image/jpeg" } }, u2, `49173${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`);
    await runWhatsAppMediaTick(waEnv, { fetchFn: fakeGraph, now: new Date(Date.now() + 8 * 86_400_000) });
    const r2 = await env.DB.prepare(`SELECT m.media_status FROM wa_messages m JOIN wa_threads t ON t.id = m.thread_id WHERE t.wa_user_id = ?`).bind(u2).first<{ media_status: string }>();
    expect(r2?.media_status).toBe("expired");
  });
});

describe("WhatsApp – Prüfsumme", () => {
  it("akzeptiert Hex (Abruf) und Base64 (Webhook), lehnt Abweichungen ab", async () => {
    const { sha256Matches } = await import("../src/whatsapp/media.js");
    const d = new Uint8Array(await crypto.subtle.digest("SHA-256", IMG));
    const hex = [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
    const b64 = btoa(String.fromCharCode(...d));
    const forms = { hex, b64: b64.replace(/=+$/, "") };
    expect(sha256Matches(forms, [hex.toUpperCase(), null])).toBe(true);
    expect(sha256Matches(forms, [null, b64])).toBe(true);
    expect(sha256Matches(forms, [hex, b64])).toBe(true);
    expect(sha256Matches(forms, [null, undefined])).toBe(true);
    expect(sha256Matches(forms, ["0".repeat(64)])).toBe(false);
    expect(sha256Matches(forms, ["AAAA"])).toBe(false);
  });
});
