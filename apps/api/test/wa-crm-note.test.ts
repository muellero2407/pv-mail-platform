import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { requiredPermission } from "../src/auth/permissions.js";
import type { Env } from "../src/env.js";
import { crc32 } from "../src/lib/zip.js";
import { waNoteParts, type WaNoteMessage } from "../src/whatsapp/crm-note.js";

const TENANT = "11111111-1111-4111-8111-111111111111";

/** Nachgebautes Photovate: merkt sich angelegte Notizen. */
class FakePhotovate {
  notes: Record<string, unknown>[] = [];
  fail = 0;
  fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const path = url.pathname.replace(/^\/rest\/v1\//, "");
    const method = init?.method ?? "GET";
    if (method === "GET" && path === "contacts") return Response.json([{ tenant_id: TENANT }]);
    if (method === "GET" && path === "countries") return Response.json([{ id: crypto.randomUUID() }]);
    if (method === "POST" && path === "notes") {
      if (this.fail > 0) {
        this.fail--;
        return Response.json({ message: "kaputt" }, { status: 400 });
      }
      this.notes.push(JSON.parse(String(init!.body)) as Record<string, unknown>);
      return Response.json([{ id: crypto.randomUUID() }], { status: 201 });
    }
    return Response.json([]);
  };
}

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey as CryptoKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
});
beforeEach(async () => {
  await env.DB.prepare(`DELETE FROM settings WHERE key IN ('crm_write', 'crm_write_meta')`).run();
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
const testEnv = () => ({ ...(env as unknown as Env), PHOTOVATE_API_TOKEN: "test-token" }) as Env;
function setup(pv = new FakePhotovate()) {
  const app = createApp({ accessKeys: () => keys, crmFetch: pv.fetch });
  const api = async (path: string, method = "GET", body?: unknown) =>
    app.request(`/api/admin/whatsapp${path}`, { method, headers: await auth(), body: body === undefined ? undefined : JSON.stringify(body) }, testEnv());
  return { pv, api };
}
const ulid = () => `01J${crypto.randomUUID().replace(/-/g, "").toUpperCase().replace(/[ILOU]/g, "A").slice(0, 23)}`;

async function enable(on = true) {
  await env.DB.prepare(`INSERT INTO settings (key, value, updated_at) VALUES ('crm_write', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
    .bind(JSON.stringify({ whatsapp: { enabled: on } }), new Date().toISOString())
    .run();
}

async function thread(o: { photovate?: boolean; contact?: boolean } = {}) {
  const now = Date.now();
  const iso = new Date(now).toISOString();
  let contactId: string | null = null;
  if (o.contact !== false) {
    contactId = ulid();
    await env.DB.prepare(`INSERT INTO contacts (id, email, first_name, last_name, status, photovate_id, created_at, updated_at) VALUES (?, ?, 'Max', 'Muster', 'none', ?, ?, ?)`)
      .bind(contactId, `${contactId.toLowerCase()}@example.test`, o.photovate === false ? null : crypto.randomUUID(), iso, iso)
      .run();
  }
  const id = ulid();
  await env.DB.prepare(`INSERT INTO wa_threads (id, wa_phone, contact_id, created_at, updated_at, last_message_at) VALUES (?, '+491511234567', ?, ?, ?, ?)`)
    .bind(id, contactId, iso, iso, iso)
    .run();
  const msgs = [ulid(), ulid(), ulid()];
  const key = `wa/${id}/${msgs[2]}.jpg`;
  await env.WA_MEDIA!.put(key, new Uint8Array([1, 2, 3, 4]));
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO wa_messages (id, thread_id, direction, type, body, status, created_at) VALUES (?, ?, 'in', 'text', 'Passt Donnerstag 10 Uhr?', 'received', ?)`).bind(
      msgs[0],
      id,
      new Date(now - 3 * 60_000).toISOString(),
    ),
    env.DB.prepare(`INSERT INTO wa_messages (id, thread_id, direction, type, body, status, sent_by, created_at) VALUES (?, ?, 'out', 'text', 'Ja, wir kommen.', 'read', 'team@example.test', ?)`).bind(
      msgs[1],
      id,
      new Date(now - 2 * 60_000).toISOString(),
    ),
    env.DB.prepare(
      `INSERT INTO wa_messages (id, thread_id, direction, type, body, status, created_at, media_key, media_mime, media_status) VALUES (?, ?, 'in', 'image', '📷 Bild: Zählerschrank', 'received', ?, ?, 'image/jpeg', 'stored')`,
    ).bind(msgs[2], id, new Date(now - 60_000).toISOString(), key),
  ]);
  return { id, msgs, contactId };
}

describe("WhatsApp → Photovate (Notiz)", () => {
  it("Rechte: Übertragen = Postfach bearbeiten, ZIP = Postfach ansehen", () => {
    expect(requiredPermission("POST", "/whatsapp/threads/abc/crm-note")).toBe("whatsapp:edit");
    expect(requiredPermission("GET", "/whatsapp/threads/abc/files.zip")).toBe("whatsapp:view");
  });

  it("Notiztext: Zeit, Absender, Datei mit Download-Namen; lange Verläufe in Teilen", () => {
    const base = { type: "text", media_mime: null, media_filename: null, media_status: null } as const;
    const msgs: WaNoteMessage[] = [
      { ...base, id: "a", direction: "in", body: "Hallo\nzweite Zeile", sent_by: null, created_at: "2026-12-30T13:32:00.000Z" },
      { ...base, id: "b", direction: "out", body: "Gern", sent_by: "anna@example.test", created_at: "2026-12-30T13:35:00.000Z" },
      { ...base, id: "c", direction: "in", type: "image", body: "📷 Bild", sent_by: null, created_at: "2026-12-30T13:40:00.000Z", media_mime: "image/jpeg", media_status: "stored" },
    ];
    const [p] = waNoteParts(msgs, { name: "Max Muster", phone: "+491511234567" }, { "anna@example.test": "Anna Beispiel" }, "anna@example.test");
    expect(p!.ids).toEqual(["a", "b", "c"]);
    expect(p!.text).toContain("WhatsApp-Verlauf mit Max Muster (+491511234567)");
    expect(p!.text).toContain("30.12.2026, 14:32 · Kunde: Hallo\n    zweite Zeile");
    expect(p!.text).toContain("14:35 · Anna Beispiel: Gern");
    expect(p!.text).toContain("Datei im Cockpit: Max-Muster_2026-12-30_14-40_Bild.jpg");
    expect(p!.text).toContain("– übertragen von Anna Beispiel (Marketing Cockpit)");
    const many = Array.from({ length: 200 }, (_, i) => ({ ...base, id: `m${i}`, direction: "in" as const, body: "x".repeat(80), sent_by: null, created_at: "2026-12-30T13:32:00.000Z" }));
    const parts = waNoteParts(many, { name: "Max", phone: null }, {}, "t@example.test");
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((x) => x.text.length <= 6000)).toBe(true);
    expect(parts[0]!.text).toContain("Teil 1/");
    expect(parts.flatMap((x) => x.ids)).toHaveLength(200);
  });

  it("nur mit eingeschaltetem Schalter, Bestätigung und Photovate-Kontakt", async () => {
    const { api, pv } = setup();
    const t = await thread();
    expect((await api(`/threads/${t.id}/crm-note`, "POST", { messageIds: t.msgs })).status).toBe(400); // ohne confirm
    expect((await api(`/threads/${t.id}/crm-note`, "POST", { messageIds: t.msgs, confirm: true })).status).toBe(409); // ausgeschaltet
    await enable();
    const local = await thread({ photovate: false });
    const r1 = await api(`/threads/${local.id}/crm-note`, "POST", { messageIds: local.msgs, confirm: true });
    expect(r1.status).toBe(400);
    expect(((await r1.json()) as { error: string }).error).toBe("not_in_crm");
    const none = await thread({ contact: false });
    expect(((await (await api(`/threads/${none.id}/crm-note`, "POST", { messageIds: none.msgs, confirm: true })).json()) as { error: string }).error).toBe("no_contact");
    expect(pv.notes).toHaveLength(0);
  });

  it("überträgt ausgewählte Nachrichten einmal; GET zeigt den Stand; Fehler lassen sich wiederholen", async () => {
    const { api, pv } = setup();
    await enable();
    const t = await thread();
    pv.fail = 1;
    const bad = (await (await api(`/threads/${t.id}/crm-note`, "POST", { messageIds: [t.msgs[0]], confirm: true })).json()) as { ok: boolean; writes: { status: string }[] };
    expect(bad.ok).toBe(false);
    expect(bad.writes[0]!.status).toBe("failed");

    const r = await api(`/threads/${t.id}/crm-note`, "POST", { messageIds: t.msgs, confirm: true });
    const body = (await r.json()) as { ok: boolean; messages: number; writes: { status: string }[] };
    expect(body.ok).toBe(true);
    expect(body.messages).toBe(3); // fehlgeschlagene Nachricht ist wieder dabei
    expect(pv.notes).toHaveLength(1);
    expect(pv.notes[0]!.record_table_name).toBe("contacts");
    expect(String(pv.notes[0]!.content ?? pv.notes[0]!.text ?? JSON.stringify(pv.notes[0]))).toContain("Passt Donnerstag 10 Uhr?");

    const again = await api(`/threads/${t.id}/crm-note`, "POST", { since: "2000-01-01T00:00:00.000Z", confirm: true });
    expect(((await again.json()) as { error: string }).error).toBe("nothing_new");

    const detail = (await (await api(`/threads/${t.id}`)).json()) as { messages: { id: string; crm_status: string | null }[]; crm: { enabled: boolean; target: boolean } };
    expect(detail.crm).toMatchObject({ enabled: true, target: true });
    expect(detail.messages.every((m) => m.crm_status === "done")).toBe(true);
  });

  it("Dateien als ZIP mit Download-Namen und richtiger Prüfsumme", async () => {
    const { api } = setup();
    const t = await thread();
    const r = await api(`/threads/${t.id}/files.zip`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/zip");
    expect(r.headers.get("content-disposition")).toContain("Max-Muster_");
    const buf = new Uint8Array(await r.arrayBuffer());
    const v = new DataView(buf.buffer);
    expect(v.getUint32(0, true)).toBe(0x04034b50);
    const nameLen = v.getUint16(26, true);
    const name = new TextDecoder().decode(buf.slice(30, 30 + nameLen));
    expect(name).toMatch(/^Max-Muster_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}_Bild\.jpg$/);
    const data = buf.slice(30 + nameLen, 34 + nameLen);
    expect([...data]).toEqual([1, 2, 3, 4]);
    expect(v.getUint32(34 + nameLen + 4, true)).toBe(crc32(new Uint8Array([1, 2, 3, 4])));
    // Ende des Archivs: ein Eintrag
    expect(v.getUint32(buf.length - 22, true)).toBe(0x06054b50);
    expect(v.getUint16(buf.length - 22 + 10, true)).toBe(1);
    const empty = await thread();
    await env.DB.prepare(`UPDATE wa_messages SET media_status = 'deleted' WHERE thread_id = ?`).bind(empty.id).run();
    expect((await api(`/threads/${empty.id}/files.zip`)).status).toBe(404);
  });

  it("crc32 stimmt mit dem bekannten Prüfwert überein", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });
});
