import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { requiredPermission } from "../src/auth/permissions.js";
import type { Env } from "../src/env.js";

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey as CryptoKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
});
async function auth(): Promise<Record<string, string>> {
  const t = await new SignJWT({ email: "admin@example.test" })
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
const testEnv = env as Env;
const api = async (path: string, method = "GET") => app.request(`/api/admin/whatsapp${path}`, { method, headers: await auth() }, testEnv);
const ulid = () => `01J${crypto.randomUUID().replace(/-/g, "").toUpperCase().replace(/[ILOU]/g, "A").slice(0, 23)}`;

async function thread(): Promise<{ id: string; msgs: string[]; key: string }> {
  const id = ulid();
  const now = Date.now();
  await env.DB.prepare(`INSERT INTO wa_threads (id, wa_phone, created_at, updated_at, last_message_at, last_preview) VALUES (?, ?, ?, ?, ?, 'drei')`)
    .bind(id, `+49151${Math.floor(Math.random() * 1e7)}`, new Date(now).toISOString(), new Date(now).toISOString(), new Date(now).toISOString())
    .run();
  const msgs = [ulid(), ulid(), ulid()];
  const key = `wa/${id}/${msgs[2]}.jpg`;
  await env.WA_MEDIA!.put(key, new Uint8Array([1, 2, 3]));
  await env.DB.batch(
    msgs.map((m, i) =>
      env.DB.prepare(`INSERT INTO wa_messages (id, thread_id, direction, type, body, status, created_at, media_key, media_status) VALUES (?, ?, 'in', ?, ?, 'received', ?, ?, ?)`).bind(
        m,
        id,
        i === 2 ? "image" : "text",
        ["eins", "zwei", "drei"][i],
        new Date(now - (3 - i) * 60_000).toISOString(),
        i === 2 ? key : null,
        i === 2 ? "stored" : null,
      ),
    ),
  );
  return { id, msgs, key };
}

describe("WhatsApp löschen", () => {
  it("Löschen braucht das Sonderrecht, Antworten das Bearbeiten-Recht des Postfachs", () => {
    expect(requiredPermission("DELETE", "/whatsapp/threads/abc")).toBe("delete");
    expect(requiredPermission("DELETE", "/whatsapp/threads/abc/messages/m1")).toBe("delete");
    expect(requiredPermission("POST", "/whatsapp/threads/abc/reply")).toBe("whatsapp:edit");
  });

  it("löscht eine Nachricht samt Datei und aktualisiert die Vorschau", async () => {
    const t = await thread();
    const view = (await (await api(`/threads/${t.id}`)).json()) as { canDelete: boolean };
    expect(view.canDelete).toBe(true);
    expect((await api(`/threads/${t.id}/messages/${t.msgs[2]}`, "DELETE")).status).toBe(200);
    expect(await env.WA_MEDIA!.get(t.key)).toBeNull();
    const row = await env.DB.prepare(`SELECT last_preview FROM wa_threads WHERE id = ?`).bind(t.id).first<{ last_preview: string }>();
    expect(row?.last_preview).toBe("zwei");
    expect((await api(`/threads/${t.id}/messages/${t.msgs[2]}`, "DELETE")).status).toBe(404);
  });

  it("löscht den ganzen Verlauf mit allen Nachrichten und Dateien", async () => {
    const t = await thread();
    const res = await api(`/threads/${t.id}`, "DELETE");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ messages: 3, files: 1 });
    expect(await env.WA_MEDIA!.get(t.key)).toBeNull();
    const left = await env.DB.prepare(`SELECT count(*) AS n FROM wa_messages WHERE thread_id = ?`).bind(t.id).first<{ n: number }>();
    expect(left?.n).toBe(0);
    expect((await api(`/threads/${t.id}`)).status).toBe(404);
  });
});
