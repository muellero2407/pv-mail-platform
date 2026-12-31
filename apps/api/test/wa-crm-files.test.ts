import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { Env } from "../src/env.js";

const TENANT = "11111111-1111-4111-8111-111111111111";

/** Nachgebautes Photovate: Notizen, Dokumente (dms) und Dateispeicher. */
class FakePhotovate {
  notes: Record<string, unknown>[] = [];
  dms: Record<string, unknown>[] = [];
  objects = new Map<string, { type: string; size: number }>();
  failStorage = 0;
  failDms = 0;
  docType = "22222222-2222-4222-8222-222222222222";
  employee = "33333333-3333-4333-8333-333333333333";
  fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const method = init?.method ?? "GET";
    const h = new Headers(init?.headers);
    if (url.pathname.startsWith("/storage/v1/object/")) {
      const key = url.pathname.slice("/storage/v1/object/".length);
      if (method === "DELETE") {
        this.objects.delete(key);
        return Response.json({});
      }
      if (this.failStorage > 0) {
        this.failStorage--;
        return Response.json({ message: "nein" }, { status: 403 });
      }
      if (this.objects.has(key) && h.get("x-upsert") !== "true") return Response.json({ message: "exists" }, { status: 409 });
      const body = init!.body as ArrayBuffer;
      this.objects.set(key, { type: h.get("content-type") ?? "", size: body.byteLength });
      return Response.json({ Key: key });
    }
    const path = url.pathname.replace(/^\/rest\/v1\//, "");
    if (method === "GET" && path === "contacts") return Response.json([{ tenant_id: TENANT }]);
    if (method === "GET" && path === "countries") return Response.json([{ id: crypto.randomUUID() }]);
    if (method === "GET" && path === "document_types") return Response.json(url.searchParams.get("title") === "eq.Bilder" ? [{ id: this.docType }] : []);
    if (method === "POST" && path === "rpc/get_current_employee_id") return Response.json(this.employee);
    if (method === "POST" && path === "dms") {
      const row = JSON.parse(String(init!.body)) as Record<string, unknown>;
      if (this.failDms > 0) {
        this.failDms--;
        return Response.json({ message: "kaputt" }, { status: 400 });
      }
      if (this.dms.some((d) => d.id === row.id)) return Response.json({ code: "23505", message: "duplicate key" }, { status: 409 });
      this.dms.push(row);
      return Response.json([{ id: row.id }], { status: 201 });
    }
    if (method === "POST" && path === "notes") {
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

async function thread(o: { photovate?: boolean; contact?: boolean; deals?: number } = {}) {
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
  const deals = [crypto.randomUUID(), crypto.randomUUID()];
  if (contactId && o.deals !== 0) {
    for (const [i, d] of deals.slice(0, o.deals ?? 1).entries()) {
      await env.DB.prepare(`INSERT INTO crm_deals (id, photovate_id, photovate_contact_id, contact_id, deal_number, crm_updated_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(ulid(), d, crypto.randomUUID(), contactId, `P-${1000 + i}`, iso, iso, iso)
        .run();
    }
  }
  return { id, msgs, contactId, deals };
}

describe("WhatsApp → Photovate (Dateien ans Projekt)", () => {
  it("Datei landet als Dokument „Bilder“ am Projekt, Notiz nennt den Ablageort", async () => {
    const { api, pv } = setup();
    await enable();
    const t = await thread();
    const g = (await (await api(`/threads/${t.id}`)).json()) as { crm: { deals: { id: string; number: string }[]; docType: string } };
    expect(g.crm.deals.map((d) => d.id)).toEqual([t.deals[0]]);
    expect(g.crm.docType).toBe("Bilder");

    const r = await api(`/threads/${t.id}/crm-note`, "POST", { messageIds: t.msgs, dealId: t.deals[0], confirm: true });
    expect(r.status).toBe(200);
    const body = (await r.json()) as { ok: boolean; files: { done: number; deal: { number: string } } };
    expect(body.ok).toBe(true);
    expect(body.files.done).toBe(1);
    expect(pv.dms).toHaveLength(1);
    const d = pv.dms[0]!;
    expect(d).toMatchObject({ tenant_id: TENANT, deal_id: t.deals[0], document_type_id: pv.docType, created_by: pv.employee, mime_type: "image/jpeg", file_size: 4 });
    expect(d.file_path).toBe(`dms/${d.id}`);
    expect(d.file_url).toMatch(new RegExp(`/storage/v1/object/public/${TENANT}/dms/${d.id}$`));
    expect(String(d.file_name)).toMatch(/^Max-Muster_.*_Bild\.jpg$/);
    expect(pv.objects.get(`${TENANT}/dms/${d.id}`)).toEqual({ type: "image/jpeg", size: 4 });
    expect(String(pv.notes[0]!.note)).toContain("in Photovate: Projekt P-1000 → Bilder:");

    const after = (await (await api(`/threads/${t.id}`)).json()) as { messages: { id: string; crm_doc_status: string | null }[] };
    expect(after.messages.find((m) => m.id === t.msgs[2])!.crm_doc_status).toBe("done");

    // Nochmal: nichts Neues, keine zweite Datei.
    const again = await api(`/threads/${t.id}/crm-note`, "POST", { messageIds: t.msgs, dealId: t.deals[0], confirm: true });
    expect(again.status).toBe(400);
    expect(pv.dms).toHaveLength(1);
  });

  it("fremdes Projekt wird abgelehnt, ohne Projekt nur Notiz", async () => {
    const { api, pv } = setup();
    await enable();
    const t = await thread();
    const bad = await api(`/threads/${t.id}/crm-note`, "POST", { messageIds: t.msgs, dealId: crypto.randomUUID(), confirm: true });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toBe("deal_invalid");
    expect(pv.notes).toHaveLength(0);
    const plain = await api(`/threads/${t.id}/crm-note`, "POST", { messageIds: t.msgs, confirm: true });
    expect(plain.status).toBe(200);
    expect(pv.dms).toHaveLength(0);
    expect(String(pv.notes[0]!.note)).toContain("Datei im Cockpit:");
  });

  it("Fehler beim Ablegen: Datei wieder entfernt, später erneut mit derselben Dokument-ID", async () => {
    const { api, pv } = setup();
    await enable();
    const t = await thread();
    pv.failDms = 1;
    const r = await api(`/threads/${t.id}/crm-note`, "POST", { messageIds: [t.msgs[2]], dealId: t.deals[0], confirm: true });
    const b = (await r.json()) as { ok: boolean; files: { done: number; failed: unknown[] } };
    expect(b.ok).toBe(false);
    expect(b.files.failed).toHaveLength(1);
    expect(pv.objects.size).toBe(0); // keine verwaiste Datei
    const row = await env.DB.prepare(`SELECT crm_doc_id, crm_doc_status FROM wa_messages WHERE id = ?`).bind(t.msgs[2]).first<{ crm_doc_id: string; crm_doc_status: string }>();
    expect(row!.crm_doc_status).toBe("failed");

    // Erneut: nur die Datei (Notiz ist schon erledigt) → ok, gleiche ID.
    const r2 = await api(`/threads/${t.id}/crm-note`, "POST", { messageIds: [t.msgs[2]], dealId: t.deals[0], confirm: true });
    expect(r2.status).toBe(200);
    expect(((await r2.json()) as { files: { done: number } }).files.done).toBe(1);
    expect(pv.dms[0]!.id).toBe(row!.crm_doc_id);
  });

  it("Speicher lehnt ab → Fehler je Datei, Rest geht weiter", async () => {
    const { api, pv } = setup();
    await enable();
    const t = await thread();
    pv.failStorage = 1;
    const r = await api(`/threads/${t.id}/crm-note`, "POST", { messageIds: t.msgs, dealId: t.deals[0], confirm: true });
    const b = (await r.json()) as { ok: boolean; files: { failed: { error: string }[] }; messages: number };
    expect(b.ok).toBe(false);
    expect(b.files.failed[0]!.error).toContain("HTTP 403");
    expect(b.messages).toBe(3); // Notiz trotzdem
    expect(pv.dms).toHaveLength(0);
  });
});
