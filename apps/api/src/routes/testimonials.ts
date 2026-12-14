import { Hono } from "hono";
import { cleanTestimonials, type Testimonial } from "@pv/shared";
import type { AppEnv } from "../types.js";

const KEY = "testimonials";

export async function loadTestimonials(db: D1Database): Promise<Testimonial[]> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(KEY).first<{ value: string }>();
  if (!row) return [];
  try {
    const r = cleanTestimonials(JSON.parse(row.value));
    return "list" in r ? r.list : [];
  } catch {
    return [];
  }
}

/** Einstellungen → Kundenstimmen: Liste lesen bzw. ganz ersetzen. */
export function testimonialRoutes() {
  const app = new Hono<AppEnv>();
  app.get("/", async (c) => c.json({ items: await loadTestimonials(c.env.DB) }));
  app.put("/", async (c) => {
    const body = await c.req.json<{ items?: unknown }>().catch(() => ({}) as { items?: unknown });
    const r = cleanTestimonials(body.items);
    if ("error" in r) return c.json({ error: r.error }, 400);
    await c.env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
      .bind(KEY, JSON.stringify(r.list), new Date().toISOString(), c.get("user").email)
      .run();
    return c.json({ items: r.list });
  });
  return app;
}
