import { Hono } from "hono";
import { draftJob, imageIdeasJob, parseDraft, parseImageIdeas, parseRewrite, parseSubjects, REWRITE, rewriteJob, subjectsJob, type RewriteStyle } from "../blog/newsletter.js";
import { askAi, countUse, hasKey, providerOf } from "../blog/service.js";
import { AiError } from "../blog/text.js";
import type { AppDeps, AppEnv } from "../types.js";
import type { Live } from "./blog.js";

/** Newsletter mit KI: liefert nur Vorschläge, speichert und verschickt nichts. */
export function newsletterAiRoutes(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  app.onError((err, c) => {
    if (err instanceof AiError) {
      console.warn("Newsletter-KI:", err.code, err.message);
      return c.json({ error: err.code, message: err.message }, 502);
    }
    throw err;
  });

  /** Eingerichtete Anbieter und veröffentlichte Blogbeiträge als Vorlage. */
  app.get("/", async (c) => {
    const rows = await c.env.DB.prepare(`SELECT id, live_json FROM blog_posts WHERE live_json IS NOT NULL ORDER BY published_at DESC LIMIT 50`).all<{ id: string; live_json: string }>();
    const site = (c.env.WEBSITE_URL ?? "").replace(/\/+$/, "");
    return c.json({
      gemini: hasKey(c.env, "gemini"),
      chatgpt: hasKey(c.env, "chatgpt"),
      posts: rows.results.map((r) => {
        const live = JSON.parse(r.live_json) as Live;
        return { id: r.id, title: live.title, url: `${site}/blog/${live.slug}/`, image: live.image };
      }),
    });
  });

  app.post("/draft", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const provider = providerOf(body.provider);
    if (!hasKey(c.env, provider)) return c.json({ error: "ai_not_configured" }, 503);
    let source = typeof body.notes === "string" ? body.notes.trim().slice(0, 5000) : "";
    const fromPost = typeof body.postId === "string";
    if (fromPost) {
      const row = await c.env.DB.prepare(`SELECT live_json FROM blog_posts WHERE id = ? AND live_json IS NOT NULL`).bind(body.postId).first<{ live_json: string }>();
      if (!row) return c.json({ error: "post_not_found" }, 404);
      const live = JSON.parse(row.live_json) as Live;
      source = `${live.title}\n\n${live.body}`;
    }
    if (source.length < 20) return c.json({ error: "too_short" }, 400);
    if (!(await countUse(c.env.DB, "text"))) return c.json({ error: "ai_daily_limit" }, 429);
    return c.json(parseDraft(await askAi(c.env, deps, provider, (style) => draftJob(source, fromPost, style))));
  });

  app.post("/subjects", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const provider = providerOf(body.provider);
    if (!hasKey(c.env, provider)) return c.json({ error: "ai_not_configured" }, 503);
    const text = typeof body.text === "string" ? body.text.trim().slice(0, 8000) : "";
    if (text.length < 60) return c.json({ error: "too_short" }, 400);
    if (!(await countUse(c.env.DB, "text"))) return c.json({ error: "ai_daily_limit" }, 429);
    const current = typeof body.subject === "string" ? body.subject.trim().slice(0, 300) : "";
    return c.json({ ideas: parseSubjects(await askAi(c.env, deps, provider, (style) => subjectsJob(text, current, style))) });
  });

  /** Bildideen und genannte Produkte. Die Bilder selbst erzeugt /blog/ai/image. */
  app.post("/image-ideas", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const provider = providerOf(body.provider);
    if (!hasKey(c.env, provider)) return c.json({ error: "ai_not_configured" }, 503);
    const text = typeof body.text === "string" ? body.text.trim().slice(0, 8000) : "";
    if (text.length < 60) return c.json({ error: "too_short" }, 400);
    if (!(await countUse(c.env.DB, "text"))) return c.json({ error: "ai_daily_limit" }, 429);
    return c.json(parseImageIdeas(await askAi(c.env, deps, provider, (style) => imageIdeasJob(text, style))));
  });

  /** Einen Textbaustein überarbeiten. Links und Platzhalter ersetzt der Browser vorher durch Nummern. */
  app.post("/rewrite", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const provider = providerOf(body.provider);
    if (!hasKey(c.env, provider)) return c.json({ error: "ai_not_configured" }, 503);
    if (typeof body.style !== "string" || !Object.hasOwn(REWRITE, body.style)) return c.json({ error: "invalid_style" }, 400);
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (text.length < 20) return c.json({ error: "too_short" }, 400);
    if (text.length > 6000) return c.json({ error: "too_long" }, 400);
    if (!(await countUse(c.env.DB, "text"))) return c.json({ error: "ai_daily_limit" }, 429);
    return c.json({ text: parseRewrite(await askAi(c.env, deps, provider, (style) => rewriteJob(text, body.style as RewriteStyle, style))) });
  });

  return app;
}
