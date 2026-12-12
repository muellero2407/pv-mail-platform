import { Hono } from "hono";
import type { AppEnv } from "../types.js";

const MAX_LIMIT = 100;

/** Admin: eingegangene Leads ansehen (nur lesen). */
export function leadRoutes() {
  const app = new Hono<AppEnv>();

  app.get("/", async (c) => {
    const q = (c.req.query("q") ?? "").trim().toLowerCase();
    const source = (c.req.query("source") ?? "").trim();
    const tests = c.req.query("tests") === "1";
    const limit = Math.min(Math.max(Number.parseInt(c.req.query("limit") ?? "50", 10) || 50, 1), MAX_LIMIT);
    const offset = Math.max(Number.parseInt(c.req.query("offset") ?? "0", 10) || 0, 0);

    const where: string[] = [];
    const binds: unknown[] = [];
    if (!tests) where.push("l.is_test = 0");
    if (source) {
      where.push("l.source = ?");
      binds.push(source);
    }
    if (q) {
      where.push(
        `(instr(lower(coalesce(c.email,'')), ?) > 0 OR instr(lower(coalesce(c.first_name,'') || ' ' || coalesce(c.last_name,'')), ?) > 0
          OR instr(coalesce(l.campaign_id,''), ?) > 0)`,
      );
      binds.push(q, q, q);
    }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const from = `FROM leads l LEFT JOIN contacts c ON c.id = l.contact_id ${whereSql}`;

    const [rows, total, summary] = await Promise.all([
      c.env.DB.prepare(
        `SELECT l.id, l.source, l.form_id, l.campaign_id, l.click_id_type, l.click_id IS NOT NULL AS has_click_id, l.is_test, l.status,
                l.received_at, l.contact_id, c.first_name, c.last_name, c.email, c.phone, c.status AS contact_status,
                c.photovate_id IS NOT NULL AS in_photovate
         ${from}
         ORDER BY l.received_at DESC, l.id DESC
         LIMIT ? OFFSET ?`,
      )
        .bind(...binds, limit, offset)
        .all(),
      c.env.DB.prepare(`SELECT COUNT(*) AS n ${from}`).bind(...binds).first<{ n: number }>(),
      c.env.DB.prepare(
        `SELECT source, SUM(is_test = 0) AS leads, SUM(is_test = 1) AS tests, MAX(received_at) AS last_at,
                SUM(is_test = 0 AND received_at >= ?) AS last_7d
         FROM leads GROUP BY source ORDER BY source`,
      )
        .bind(new Date(Date.now() - 7 * 86400_000).toISOString())
        .all(),
    ]);
    const base = (c.env.PUBLIC_BASE_URL ?? "").replace(/\/+$/, "");
    return c.json({
      items: rows.results,
      total: total?.n ?? 0,
      summary: summary.results,
      webhooks: { google_ads: `${base}/webhooks/google-ads/leads`, meta_ads: `${base}/webhooks/meta/leads`, landingpage: `${base}/webhooks/leads`, form: `${base}/f/anfrage` },
    });
  });

  return app;
}
