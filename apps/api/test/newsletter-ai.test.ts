import { env } from "cloudflare:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { requiredPermission } from "../src/auth/permissions.js";
import type { Env } from "../src/env.js";
import type { AppDeps } from "../src/types.js";

let headers: Record<string, string>;
let keys: JWTVerifyGetKey;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
  const jwt = await new SignJWT({ email: "nl@example.com" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setSubject("nl")
    .setIssuer("https://test-team.cloudflareaccess.com")
    .setAudience("test-aud")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(pair.privateKey as CryptoKey);
  headers = { "cf-access-jwt-assertion": jwt, "content-type": "application/json" };
});

const withKeys = (over: Partial<Env> = {}): Env => ({ ...(env as unknown as Env), GEMINI_API_KEY: "geheim", WEBSITE_URL: "https://site.example/", ...over });
const call = (method: string, path: string, body?: unknown, deps: AppDeps = {}, e: Env = withKeys()) =>
  createApp({ accessKeys: () => keys, ...deps }).request(`/api/admin${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, e);

const DRAFT = {
  subject: "Speicher\nnachrüsten",
  preheader: "Kurz erklärt",
  headline: "Mehr vom eigenen Strom",
  intro: "Hallo {{unsubscribe_url}} mehr [hier](https://boese.example/).",
  sections: [{ heading: "A", text: "- eins\n- zwei" }, { heading: "leer", text: "" }],
  closing: "Fragen Sie uns.",
  button: "Beratung anfragen",
  check: ["Zahl prüfen", 5],
};
/** Fängt den Auftrag ab und antwortet wie Gemini. */
function gemini(answer: unknown) {
  const seen: { input: string; store: boolean }[] = [];
  const geminiFetch: AppDeps["geminiFetch"] = async (_u, init) => {
    seen.push(JSON.parse(init!.body as string) as (typeof seen)[number]);
    return Response.json({ status: "completed", steps: [{ type: "model_output", content: [{ type: "text", text: JSON.stringify(answer) }] }] });
  };
  return { seen, geminiFetch };
}

describe("Newsletter mit KI", () => {
  it("Entwurf aus Stichworten, ohne Platzhalter und Links der KI", async () => {
    const g = gemini(DRAFT);
    const r = await call("POST", "/newsletter-ai/draft", { notes: "Speicher nachrüsten für Bestandskunden" }, g);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ...DRAFT, subject: "Speicher nachrüsten", intro: "Hallo  mehr hier.", sections: [DRAFT.sections[0]], check: ["Zahl prüfen"] });
    expect(g.seen[0]!.input).toContain("Speicher nachrüsten für Bestandskunden");
    expect(g.seen[0]!.store).toBe(false);
    expect((await call("POST", "/newsletter-ai/draft", { notes: "kurz" }, g)).status).toBe(400);
    expect(g.seen).toHaveLength(1);
  });

  it("Entwurf aus einem Blogbeitrag nur, wenn er veröffentlicht ist", async () => {
    const { id } = (await (await call("POST", "/blog", {})).json()) as { id: string };
    await call("PUT", `/blog/${id}`, { title: "Notstrom verstehen", body: "Veröffentlichter Inhalt", teaser: "Kurz" });
    const g = gemini(DRAFT);
    expect((await call("POST", "/newsletter-ai/draft", { postId: id }, g)).status).toBe(404);
    await call("POST", `/blog/${id}/publish`, {}, { websiteFetch: async () => Response.json({ success: true }) });
    await call("PUT", `/blog/${id}`, { body: "Noch geheimer Entwurf" });
    expect((await call("POST", "/newsletter-ai/draft", { postId: id }, g)).status).toBe(200);
    expect(g.seen[0]!.input).toContain("Veröffentlichter Inhalt");
    expect(g.seen[0]!.input).not.toContain("geheimer");
    const setup = (await (await call("GET", "/newsletter-ai")).json()) as { gemini: boolean; chatgpt: boolean; posts: { id: string; url: string }[] };
    expect(setup).toMatchObject({ gemini: true, chatgpt: false });
    expect(setup.posts.find((p) => p.id === id)!.url).toBe("https://site.example/blog/notstrom-verstehen/");
  });

  it("Betreffzeilen von ChatGPT mit strengem Schema in jeder Ebene", async () => {
    let schema: { additionalProperties: boolean; properties: { ideas: { items: { additionalProperties: boolean } } } } | null = null;
    const ideas = [1, 2, 3, 4].map((n) => ({ subject: `Betreff ${n}`, preheader: "" }));
    const openaiFetch: AppDeps["openaiFetch"] = async (_u, init) => {
      schema = (JSON.parse(init!.body as string) as { text: { format: { schema: typeof schema } } }).text.format.schema;
      return Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ ideas }) }] }] });
    };
    const body = { provider: "chatgpt", text: "Ein Newsletter-Text, der lang genug ist, damit Vorschläge sinnvoll sind." };
    const r = await call("POST", "/newsletter-ai/subjects", body, { openaiFetch }, withKeys({ OPENAI_API_KEY: "x" }));
    expect(await r.json()).toEqual({ ideas: ideas.slice(0, 3) });
    expect(schema!.additionalProperties).toBe(false);
    expect(schema!.properties.ideas.items.additionalProperties).toBe(false);
    expect((await call("POST", "/newsletter-ai/subjects", body)).status).toBe(503);
  });

  it("überarbeitet einen Text und lässt Nummern für Links und Platzhalter stehen", async () => {
    const g = gemini({ text: "Hallo ⟦1⟧, {{email}} siehe [hier](link-1)." });
    const body = { style: "shorter", text: "Hallo ⟦1⟧, alles Weitere finden Sie [hier](link-1)." };
    const r = await call("POST", "/newsletter-ai/rewrite", body, g);
    expect(await r.json()).toEqual({ text: "Hallo ⟦1⟧, email siehe [hier](link-1)." });
    expect(g.seen[0]!.input).toContain("auf etwa die Hälfte");
    for (const bad of [{ ...body, style: "toString" }, { ...body, text: "kurz" }, { ...body, text: "x".repeat(6001) }]) expect((await call("POST", "/newsletter-ai/rewrite", bad, g)).status).toBe(400);
    expect(g.seen).toHaveLength(1);
    expect((await call("POST", "/newsletter-ai/rewrite", body, gemini({ text: "" }))).status).toBe(502);
  });

  it("Modell und Schreibstil aus den Einstellungen gelten für jeden Aufruf", async () => {
    const style = { address: "du", tone: "casual", length: "short", rules: "Immer Stromspeicher sagen", sample: "Moin, so klingen wir." };
    const saved = await call("PUT", "/ai-settings", { models: { gemini: "gemini-4-neon", chatgpt: "erfunden" }, style });
    expect(await saved.json()).toEqual({ settings: { models: { gemini: "gemini-4-neon", chatgpt: "gpt-6.1-terra" }, style } });
    const g = gemini(DRAFT) as ReturnType<typeof gemini> & { seen: { model: string; system_instruction: string }[] };
    await call("POST", "/newsletter-ai/draft", { notes: "Speicher nachrüsten für Bestandskunden" }, g);
    expect(g.seen[0]).toMatchObject({ model: "gemini-4-neon" });
    for (const part of ["Du-Form", "locker", "Immer Stromspeicher sagen", "Moin, so klingen wir.", "keine Zahlen"]) expect(g.seen[0]!.system_instruction).toContain(part);
    expect(g.seen[0]!.input).toContain("70 bis 120 Wörtern");
    const rw = gemini({ text: "Neu" }) as typeof g;
    await call("POST", "/newsletter-ai/rewrite", { style: "simpler", text: "Ein Text, der lang genug ist." }, rw);
    expect(rw.seen[0]!.system_instruction).not.toContain("Du-Form");

    const gone = await call("POST", "/newsletter-ai/draft", { notes: "Speicher nachrüsten für Bestandskunden" }, { geminiFetch: async () => Response.json({ error: { message: "not found" } }, { status: 404 }) });
    expect(((await gone.json()) as { error: string }).error).toBe("ai_model");
    await call("PUT", "/ai-settings", {});
    expect(requiredPermission("PUT", "/ai-settings")).toBe("design:edit");
  });

  it("Bildideen mit den genannten Produkten", async () => {
    const g = gemini({ ideas: [1, 2, 3, 4].map((i) => ({ motif: `Heizungskeller mit Speicher ${i}`, alt: `Keller ${i}` })), products: ["my-PV AC ELWA 2", "my-PV AC ELWA 2", "", 5] });
    const text = "Mit dem my-PV AC ELWA 2 erwärmen Sie Wasser mit Sonnenstrom vom eigenen Dach.";
    const res = await call("POST", "/newsletter-ai/image-ideas", { text }, g);
    const out = (await res.json()) as { ideas: { motif: string; alt: string }[]; products: string[] };
    expect(out.ideas).toHaveLength(3);
    expect(out.ideas[0]).toEqual({ motif: "Heizungskeller mit Speicher 1", alt: "Keller 1" });
    expect(out.products[0]).toBe("my-PV AC ELWA 2");
    expect(out.products.filter((p) => p.includes("ELWA"))).toHaveLength(1);
    expect((await call("POST", "/newsletter-ai/image-ideas", { text: "kurz" }, g)).status).toBe(400);
    expect((await call("POST", "/newsletter-ai/image-ideas", { text }, gemini({ ideas: [] }))).status).toBe(502);
    expect(requiredPermission("POST", "/newsletter-ai/image-ideas")).toContain("newsletter:edit");
  });

  it("leere Antworten und Rechte", async () => {
    expect((await call("POST", "/newsletter-ai/draft", { notes: "Speicher nachrüsten für Bestandskunden" }, gemini({}))).status).toBe(502);
    expect((await call("POST", "/newsletter-ai/subjects", { text: "x".repeat(80) }, gemini(null))).status).toBe(502);
    expect(requiredPermission("POST", "/newsletter-ai/draft")).toContain("blog:edit");
    expect(requiredPermission("GET", "/newsletter-ai")).toBe("view");
  });
});
