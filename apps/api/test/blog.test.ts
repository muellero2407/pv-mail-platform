import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { requiredPermission } from "../src/auth/permissions.js";
import type { Env } from "../src/env.js";
import type { AppDeps } from "../src/types.js";

const HOOK = "https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/test";
let headers: Record<string, string>;
let keys: JWTVerifyGetKey;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
  const jwt = await new SignJWT({ email: "blog@example.com" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setSubject("blog")
    .setIssuer("https://test-team.cloudflareaccess.com")
    .setAudience("test-aud")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(pair.privateKey as CryptoKey);
  headers = { "cf-access-jwt-assertion": jwt, "content-type": "application/json" };
});

const withKeys = (over: Partial<Env> = {}): Env => ({ ...(env as unknown as Env), GEMINI_API_KEY: "geheim", WEBSITE_DEPLOY_HOOK_URL: HOOK, ...over });
const call = (method: string, path: string, body?: unknown, deps: AppDeps = {}, e: Env = withKeys()) =>
  createApp({ accessKeys: () => keys, websiteFetch: async () => Response.json({ success: true }), ...deps }).request(
    `/api/admin/blog${path}`,
    { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
    e,
  );
interface P { id: string; slug: string; live: boolean; changed: boolean; updated_at: string; title: string }
const json = async <T>(r: Response | Promise<Response>) => (await (await r).json()) as T;
const publicPosts = async () => (await json<{ posts: { slug: string; title: string; html: string; image: unknown }[] }>(createApp({}).request("/f/blog/posts.json", {}, withKeys()))).posts;

async function make(title: string): Promise<P> {
  const { id } = await json<{ id: string }>(call("POST", "", {}));
  return (await json<{ post: P }>(call("PUT", `/${id}`, { title, body: "## Teil\n\nInhalt", teaser: "Kurz" }))).post;
}

describe("Blog", () => {
  it("Entwürfe bleiben unsichtbar, erst Veröffentlichen zeigt den Stand", async () => {
    const p = await make("Speicher größer planen");
    expect((await publicPosts()).some((x) => x.title === p.title)).toBe(false);

    let hook = "";
    const r = await json<{ build: string; post: P }>(call("POST", `/${p.id}/publish`, {}, { websiteFetch: async (u, i) => ((hook = `${i?.method} ${u}`), Response.json({ success: true })) }));
    expect(r.build).toBe("started");
    expect(hook).toBe(`POST ${HOOK}`);
    expect(r.post).toMatchObject({ slug: "speicher-groesser-planen", live: true, changed: false });
    const live = (await publicPosts()).find((x) => x.slug === r.post.slug)!;
    expect(live.html).toBe("<h2>Teil</h2>\n<p>Inhalt</p>");
    expect(JSON.stringify(live)).not.toContain("blog@example.com");

    await new Promise((ok) => setTimeout(ok, 5));
    const edited = await json<{ post: P }>(call("PUT", `/${p.id}`, { title: "Neu" }));
    expect(edited.post).toMatchObject({ live: true, changed: true });
    expect((await publicPosts()).find((x) => x.slug === r.post.slug)!.title).toBe("Speicher größer planen");
    const again = await json<{ post: P }>(call("POST", `/${p.id}/publish`, {}));
    expect(again.post).toMatchObject({ slug: "speicher-groesser-planen", changed: false });

    expect((await call("DELETE", `/${p.id}`)).status).toBe(409);
    await call("POST", `/${p.id}/unpublish`, {});
    expect((await publicPosts()).some((x) => x.slug === r.post.slug)).toBe(false);
    expect((await call("DELETE", `/${p.id}`)).status).toBe(200);
  });

  it("gleiche Überschrift bekommt eine eigene Adresse", async () => {
    const [a, b] = [await make("Doppelt"), await make("Doppelt")];
    const one = await json<{ post: P }>(call("POST", `/${a.id}/publish`, {}));
    const two = await json<{ post: P }>(call("POST", `/${b.id}/publish`, {}));
    expect([one.post.slug, two.post.slug]).toEqual(["doppelt", "doppelt-2"]);
  });

  it("veröffentlicht auch lange Überschriften (D1: LIKE nur bis 50 Byte)", async () => {
    const title = "Mieterstrommodell: PV-Strom direkt an Mieter verkaufen und Kosten sparen";
    const slugs: string[] = [];
    for (let i = 0; i < 2; i++) {
      const p = await make(title);
      const r = await call("POST", `/${p.id}/publish`, {});
      expect(r.status).toBe(200);
      slugs.push((await json<{ post: P }>(r)).post.slug);
    }
    const slug = "mieterstrommodell-pv-strom-direkt-an-mieter-verkaufen-und-kosten-sparen";
    expect(slugs).toEqual([slug, `${slug}-2`]);
  });

  it("prüft Pflichtfelder, Bildquelle und gleichzeitige Änderungen", async () => {
    const { id } = await json<{ id: string }>(call("POST", "", {}));
    const inc = await call("POST", `/${id}/publish`, {});
    expect(inc.status).toBe(400);
    expect((await json<{ message: string }>(inc)).message).toContain("Überschrift");
    expect((await call("PUT", `/${id}`, { image_url: "https://fremd.de/x.jpg" })).status).toBe(400);
    expect((await call("PUT", `/${id}`, { title: "A", base: "2020-01-01T00:00:00.000Z" })).status).toBe(409);
  });

  it("meldet fehlende oder gestörte Verbindung zur Website, ohne den Beitrag zu verlieren", async () => {
    const p = await make("Ohne Verbindung");
    expect((await json<{ build: string }>(call("POST", `/${p.id}/publish`, {}, {}, withKeys({ WEBSITE_DEPLOY_HOOK_URL: undefined })))).build).toBe("not_configured");
    expect((await json<{ build: string }>(call("POST", `/${p.id}/publish`, {}, { websiteFetch: async () => { throw new Error("x"); } }))).build).toBe("failed");
    expect((await json<{ build: string }>(call("POST", `/${p.id}/publish`, {}, {}, withKeys({ WEBSITE_DEPLOY_HOOK_URL: "https://boese.de/" })))).build).toBe("failed");
    expect((await publicPosts()).some((x) => x.slug === "ohne-verbindung")).toBe(true);
  });

  it("lässt Gemini schreiben und übernimmt nur bekannte Felder", async () => {
    let sent: { url: string; init: RequestInit } | null = null;
    const answer = { title: "T", body: "Text", category: "Photovoltaik", teaser: "K", seo_title: "S", seo_description: "D", social_text: "F", image_prompt: "Dach", image_alt: "Dach", check: ["Zahl prüfen"], id: "x" };
    const geminiFetch: AppDeps["geminiFetch"] = async (url, init) => {
      sent = { url, init: init! };
      return Response.json({ status: "completed", steps: [{ type: "thought" }, { type: "model_output", content: [{ type: "text", text: JSON.stringify(answer) }] }] });
    };
    const r = await json<{ fields: Record<string, string>; check: string[] }>(call("POST", "/ai/text", { mode: "draft", notes: "Speicher lohnt sich auch im Winter" }, { geminiFetch }));
    expect(r.fields).toMatchObject({ title: "T", body: "Text", category: "Photovoltaik" });
    expect(r.fields).not.toHaveProperty("id");
    expect(r.check).toEqual(["Zahl prüfen"]);
    expect((sent!.init.headers as Record<string, string>)["x-goog-api-key"]).toBe("geheim");
    expect(sent!.url).not.toContain("geheim");
    expect(JSON.parse(sent!.init.body as string)).toMatchObject({ store: false, response_format: { type: "text", mime_type: "application/json" } });
    const meta = await json<{ fields: Record<string, string> }>(call("POST", "/ai/text", { mode: "meta", body: "Ein fertiger Beitrag mit Text" }, { geminiFetch }));
    expect(meta.fields).not.toHaveProperty("body");
  });

  it("holt die zweite Variante von ChatGPT und gibt den Schlüssel nie preis", async () => {
    const e = withKeys({ OPENAI_API_KEY: "sk-geheim" });
    let sent: { url: string; init: RequestInit } | null = null;
    const openaiFetch: AppDeps["openaiFetch"] = async (url, init) => {
      sent = { url, init: init! };
      return Response.json({ status: "completed", output: [{ type: "reasoning" }, { type: "message", content: [{ type: "output_text", text: JSON.stringify({ title: "T2", body: "Text 2", check: [] }) }] }] });
    };
    const body = { provider: "chatgpt", mode: "draft", notes: "Speicher lohnt sich auch im Winter" };
    expect((await json<{ fields: { title: string } }>(call("POST", "/ai/text", body, { openaiFetch }, e))).fields.title).toBe("T2");
    expect(sent!.url).toBe("https://api.openai.com/v1/responses");
    const req = JSON.parse(sent!.init.body as string) as { store: boolean; text: { format: { strict: boolean; schema: { additionalProperties: boolean; required: string[]; properties: object } } } };
    expect(req.store).toBe(false);
    expect(req.text.format).toMatchObject({ strict: true, schema: { additionalProperties: false } });
    expect(req.text.format.schema.required).toEqual(Object.keys(req.text.format.schema.properties));

    const fail = async (status: number) => call("POST", "/ai/text", body, { openaiFetch: async () => Response.json({ error: { message: "Incorrect API key provided: sk-geheim" } }, { status }) }, e);
    const key = await (await fail(401)).text();
    expect(key).toContain("ai_key");
    expect(key).not.toContain("sk-geheim");
    expect((await json<{ error: string }>(fail(429))).error).toBe("ai_quota");
    const refusal: AppDeps["openaiFetch"] = async () => Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "refusal" }] }] });
    expect((await json<{ error: string }>(call("POST", "/ai/text", body, { openaiFetch: refusal }, e))).error).toBe("ai_blocked");
    expect((await call("POST", "/ai/text", body)).status).toBe(503);
  });

  it("reicht Bilder durch und übersetzt Fehler", async () => {
    const image = { steps: [{ type: "model_output", content: [{ type: "image", data: "AAAA", mime_type: "image/jpeg" }] }] };
    expect(await json(call("POST", "/ai/image", { prompt: "Haus mit Solardach" }, { geminiFetch: async () => Response.json(image) }))).toEqual(image);
    const fail = async (status: number, message = "x") => (await json<{ error: string }>(call("POST", "/ai/image", { prompt: "Haus mit Solardach" }, { geminiFetch: async () => Response.json({ error: { message } }, { status }) }))).error;
    expect(await fail(429)).toBe("ai_quota");
    expect(await fail(400, "API key not valid")).toBe("ai_key");
    expect(await fail(500)).toBe("ai_failed");
    expect((await call("POST", "/ai/image", { prompt: "Haus mit Solardach" }, {}, withKeys({ GEMINI_API_KEY: undefined }))).status).toBe(503);
  });

  it("stoppt am Tageslimit", async () => {
    await env.DB.prepare(`INSERT INTO blog_ai_usage (day, kind, n) VALUES (?, 'image', 60) ON CONFLICT(day, kind) DO UPDATE SET n = 60`).bind(new Date().toISOString().slice(0, 10)).run();
    let called = false;
    const r = await call("POST", "/ai/image", { prompt: "Haus mit Solardach" }, { geminiFetch: async () => ((called = true), Response.json({})) });
    expect(r.status).toBe(429);
    expect(called).toBe(false);
  });

  it("Rechte: bearbeiten und veröffentlichen getrennt", () => {
    expect(requiredPermission("GET", "/blog")).toEqual(["blog:view", "newsletter:view"]);
    expect(requiredPermission("PUT", "/blog/x")).toBe("blog:edit");
    expect(requiredPermission("POST", "/blog/ai/image")).toBe("blog:edit");
    expect(requiredPermission("POST", "/blog/x/publish")).toBe("newsletter.send");
    expect(requiredPermission("POST", "/blog/rebuild")).toBe("newsletter.send");
  });
});
