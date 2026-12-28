import { Hono } from "hono";
import { blogMissing, blogSlug, cleanBlogFields, renderBlogHtml, type BlogFields, type BlogLivePost } from "@pv/shared";
import { createBlogImage, writeWithGemini } from "../blog/gemini.js";
import { writeWithOpenAi } from "../blog/openai.js";
import { AiError, DAILY_LIMIT } from "../blog/text.js";
import type { Env } from "../env.js";
import { newId } from "../lib/ids.js";
import type { AppDeps, AppEnv } from "../types.js";

type Row = Omit<BlogFields, "image_ai"> & {
  id: string;
  slug: string | null;
  image_ai: number;
  live_json: string | null;
  live_at: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
};
/** Stand der letzten Veröffentlichung: Felder als Markdown, HTML entsteht erst bei der Ausgabe. */
type Live = Omit<BlogLivePost, "html"> & { body: string };

const get = (db: D1Database, id: string) => db.prepare(`SELECT * FROM blog_posts WHERE id = ?`).bind(id).first<Row>();
const fieldsOf = (r: Row): BlogFields => ({ ...r, image_ai: !!r.image_ai });

function present(r: Row) {
  const { live_json, image_ai, ...rest } = r;
  return { ...rest, image_ai: !!image_ai, live: !!live_json, changed: !!live_json && r.updated_at > (r.live_at ?? "") };
}

/** Nur Bilder aus der eigenen Mediathek. */
const ownImage = (env: Env, url: string) => {
  const base = `${(env.PUBLIC_BASE_URL ?? "").replace(/\/+$/, "")}/f/img/`;
  return url.startsWith(base) && /^[\w-]+\.(jpg|png|gif|webp)$/.test(url.slice(base.length));
};

/** Website neu bauen lassen (Cloudflare Workers Builds, Deploy Hook). Die Adresse ist ein Geheimnis. */
async function rebuild(env: Env, deps: AppDeps): Promise<"started" | "not_configured" | "failed"> {
  const url = env.WEBSITE_DEPLOY_HOOK_URL?.trim();
  if (!url) return "not_configured";
  if (!url.startsWith("https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/")) return "failed";
  try {
    const res = await (deps.websiteFetch ?? ((i, init) => fetch(i, init)))(url, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(15_000) });
    const body = (await res.json().catch(() => null)) as { success?: boolean } | null;
    if (res.ok && body?.success) return "started";
    console.error("Website-Aufbau:", res.status);
  } catch {
    console.error("Website-Aufbau: keine Verbindung");
  }
  return "failed";
}

/** Zählt den Aufruf und lehnt ab, wenn das Tageslimit erreicht ist (Kostenbremse). */
async function countUse(db: D1Database, kind: "text" | "image"): Promise<boolean> {
  const row = await db
    .prepare(
      `INSERT INTO blog_ai_usage (day, kind, n) VALUES (?, ?, 1)
       ON CONFLICT(day, kind) DO UPDATE SET n = n + 1 WHERE n < ? RETURNING n`,
    )
    .bind(new Date().toISOString().slice(0, 10), kind, DAILY_LIMIT[kind])
    .first<{ n: number }>();
  return !!row;
}

export function blogRoutes(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const gemini = deps.geminiFetch ?? ((i: string, init?: RequestInit) => fetch(i, init));
  const openai = deps.openaiFetch ?? ((i: string, init?: RequestInit) => fetch(i, init));

  app.onError((err, c) => {
    if (err instanceof AiError) {
      console.warn("Blog-KI:", err.code, err.message);
      return c.json({ error: err.code, message: err.message }, 502);
    }
    throw err;
  });

  app.get("/", async (c) => {
    const rows = await c.env.DB.prepare(
      `SELECT id, slug, title, category, image_url, live_json IS NOT NULL AS live, live_at, published_at, updated_at FROM blog_posts ORDER BY updated_at DESC LIMIT 300`,
    ).all<{ live: number; live_at: string | null; updated_at: string }>();
    return c.json({
      items: rows.results.map((r) => ({ ...r, live: !!r.live, changed: !!r.live && r.updated_at > (r.live_at ?? "") })),
      ai: !!c.env.GEMINI_API_KEY,
      chatgpt: !!c.env.OPENAI_API_KEY,
      hook: !!c.env.WEBSITE_DEPLOY_HOOK_URL,
      siteUrl: (c.env.WEBSITE_URL ?? "").replace(/\/+$/, ""),
    });
  });

  app.post("/", async (c) => {
    const id = newId();
    const now = new Date().toISOString();
    const by = c.get("user").email;
    await c.env.DB.prepare(`INSERT INTO blog_posts (id, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)`).bind(id, now, by, now, by).run();
    return c.json({ id }, 201);
  });

  app.post("/rebuild", async (c) => c.json({ build: await rebuild(c.env, deps) }));

  /** Vorschlag der KI. Speichert nichts, der Browser übernimmt die Felder in die Maske. */
  app.post("/ai/text", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const chatgpt = body.provider === "chatgpt";
    if (!(chatgpt ? c.env.OPENAI_API_KEY : c.env.GEMINI_API_KEY)) return c.json({ error: "ai_not_configured" }, 503);
    const f = cleanBlogFields(body);
    const mode = body.mode === "meta" ? "meta" : "draft";
    if ((mode === "draft" ? (f.notes ?? "") : (f.body ?? "")).trim().length < 20) return c.json({ error: "too_short" }, 400);
    if (!(await countUse(c.env.DB, "text"))) return c.json({ error: "ai_daily_limit" }, 429);
    const input = { mode, notes: f.notes ?? "", title: f.title ?? "", body: f.body ?? "" } as const;
    return c.json(await (chatgpt ? writeWithOpenAi(c.env, openai, input) : writeWithGemini(c.env, gemini, input)));
  });

  app.post("/ai/image", async (c) => {
    if (!c.env.GEMINI_API_KEY) return c.json({ error: "ai_not_configured" }, 503);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const prompt = cleanBlogFields({ image_prompt: body.prompt }).image_prompt?.trim() ?? "";
    if (prompt.length < 10) return c.json({ error: "too_short" }, 400);
    if (!(await countUse(c.env.DB, "image"))) return c.json({ error: "ai_daily_limit" }, 429);
    const res = await createBlogImage(c.env, gemini, prompt);
    return new Response(res.body, { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  });

  app.get("/:id", async (c) => {
    const row = await get(c.env.DB, c.req.param("id"));
    return row ? c.json({ post: present(row) }) : c.json({ error: "not_found" }, 404);
  });

  /** Speichern. base = updated_at beim Öffnen: verhindert, dass zwei Personen sich überschreiben. */
  app.put("/:id", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body) return c.json({ error: "invalid_json" }, 400);
    const id = c.req.param("id");
    const row = await get(c.env.DB, id);
    if (!row) return c.json({ error: "not_found" }, 404);
    const f: BlogFields = { ...fieldsOf(row), ...cleanBlogFields(body) };
    if (f.image_url && !ownImage(c.env, f.image_url)) return c.json({ error: "invalid_image" }, 400);
    if (!f.image_url) f.image_ai = false;
    const now = new Date().toISOString();
    const r = await c.env.DB.prepare(
      `UPDATE blog_posts SET title = ?, category = ?, teaser = ?, body = ?, notes = ?, image_url = ?, image_alt = ?, image_ai = ?, image_prompt = ?,
         seo_title = ?, seo_description = ?, social_text = ?, updated_at = ?, updated_by = ? WHERE id = ? AND updated_at = ?`,
    )
      .bind(f.title, f.category, f.teaser, f.body, f.notes, f.image_url, f.image_alt, f.image_ai ? 1 : 0, f.image_prompt, f.seo_title, f.seo_description, f.social_text, now, c.get("user").email, id, typeof body.base === "string" ? body.base : row.updated_at)
      .run();
    if (!r.meta.changes) return c.json({ error: "changed_elsewhere" }, 409);
    return c.json({ post: present((await get(c.env.DB, id))!) });
  });

  app.delete("/:id", async (c) => {
    const row = await get(c.env.DB, c.req.param("id"));
    if (!row) return c.json({ error: "not_found" }, 404);
    if (row.live_json) return c.json({ error: "is_live" }, 409);
    await c.env.DB.prepare(`DELETE FROM blog_posts WHERE id = ? AND live_json IS NULL`).bind(row.id).run();
    return c.json({ ok: true });
  });

  app.post("/:id/publish", async (c) => {
    const row = await get(c.env.DB, c.req.param("id"));
    if (!row) return c.json({ error: "not_found" }, 404);
    const f = fieldsOf(row);
    const missing = blogMissing(f);
    if (missing.length) return c.json({ error: "incomplete", message: `Es fehlt noch: ${missing.join(", ")}.` }, 400);
    let slug = row.slug;
    if (!slug) {
      const base = blogSlug(f.title);
      // Kein LIKE: D1 erlaubt dort höchstens 50 Byte, lange Überschriften brachen sonst ab.
      const taken = await c.env.DB.prepare(`SELECT slug FROM blog_posts WHERE slug = ?1 OR substr(slug, 1, length(?1) + 1) = ?1 || '-'`).bind(base).all<{ slug: string }>();
      const used = new Set(taken.results.map((x) => x.slug));
      slug = base;
      for (let i = 2; used.has(slug); i++) slug = `${base}-${i}`;
    }
    const now = new Date().toISOString();
    const publishedAt = row.published_at ?? now;
    const live: Live = {
      slug,
      title: f.title,
      category: f.category,
      teaser: f.teaser,
      body: f.body,
      image: f.image_url ? { url: f.image_url, alt: f.image_alt, ai: f.image_ai } : null,
      seoTitle: f.seo_title || f.title,
      seoDescription: f.seo_description || f.teaser,
      publishedAt,
      updatedAt: now,
    };
    await c.env.DB.prepare(`UPDATE blog_posts SET slug = ?, live_json = ?, live_at = ?, published_at = ? WHERE id = ?`).bind(slug, JSON.stringify(live), now, publishedAt, row.id).run();
    return c.json({ build: await rebuild(c.env, deps), post: present((await get(c.env.DB, row.id))!) });
  });

  app.post("/:id/unpublish", async (c) => {
    const row = await get(c.env.DB, c.req.param("id"));
    if (!row) return c.json({ error: "not_found" }, 404);
    await c.env.DB.prepare(`UPDATE blog_posts SET live_json = NULL, live_at = NULL WHERE id = ?`).bind(row.id).run();
    return c.json({ build: await rebuild(c.env, deps), post: present((await get(c.env.DB, row.id))!) });
  });

  return app;
}

/** Öffentlich (/f/blog/posts.json): veröffentlichte Beiträge für den Aufbau der Website. */
export function blogPublicRoutes() {
  const app = new Hono<AppEnv>();
  app.get("/blog/posts.json", async (c) => {
    const rows = await c.env.DB.prepare(`SELECT live_json FROM blog_posts WHERE live_json IS NOT NULL ORDER BY published_at DESC LIMIT 500`).all<{ live_json: string }>();
    const posts = rows.results.map((r): BlogLivePost => {
      const { body, ...rest } = JSON.parse(r.live_json) as Live;
      return { ...rest, html: renderBlogHtml(body) };
    });
    c.header("Cache-Control", "no-store");
    c.header("X-Robots-Tag", "noindex");
    return c.json({ posts });
  });
  return app;
}
