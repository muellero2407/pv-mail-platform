import { Hono } from "hono";
import type { AppEnv } from "../types.js";
import type { RequestInfo } from "../tracking/links.js";
import { verifyTrackingToken } from "../tracking/links.js";
import { recordClick, recordOpen } from "../tracking/service.js";

/** 1×1 transparentes GIF. */
const PIXEL = Uint8Array.from(atob("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"), (ch) => ch.charCodeAt(0));

function requestInfo(req: Request): RequestInfo {
  const cf = (req as Request & { cf?: { asOrganization?: string } }).cf;
  return { userAgent: req.headers.get("user-agent") ?? "", asOrganization: cf?.asOrganization ?? "", method: req.method };
}

/**
 * Öffentliche Messadressen im Newsletter (nur Public-Worker).
 * - GET /t/o/<token>       Zählpixel (immer ein GIF, auch bei ungültigem Token)
 * - GET /t/c/<token>/<n>   Link n des Newsletters → Weiterleitung auf das gespeicherte Ziel
 * Token = signierte Nachrichten-ID (keine Personendaten). Fehler beim Speichern verhindern nie die Weiterleitung.
 */
export function trackRoutes() {
  const app = new Hono<AppEnv>();

  app.get("/o/:token", async (c) => {
    const secret = c.env.UNSUBSCRIBE_SECRET;
    const raw = c.req.param("token").replace(/\.gif$/, "");
    if (secret) {
      const work = (async () => {
        const id = await verifyTrackingToken(secret, raw);
        if (id) await recordOpen(c.env.DB, id, requestInfo(c.req.raw));
      })().catch((e) => console.error("Öffnung nicht gespeichert:", e instanceof Error ? e.message : e));
      try {
        c.executionCtx.waitUntil(work);
      } catch {
        await work; // Tests ohne ExecutionContext
      }
    }
    return new Response(PIXEL, {
      headers: { "Content-Type": "image/gif", "Cache-Control": "no-store, no-cache, must-revalidate, private", Pragma: "no-cache" },
    });
  });

  app.on(["GET", "HEAD"], "/c/:token/:idx", async (c) => {
    const secret = c.env.UNSUBSCRIBE_SECRET;
    const idx = Number.parseInt(c.req.param("idx"), 10);
    const id = secret && Number.isInteger(idx) && idx >= 0 && idx < 1000 ? await verifyTrackingToken(secret, c.req.param("token")) : null;
    let target: string | null = null;
    if (id) {
      try {
        target = (await recordClick(c.env.DB, id, idx, requestInfo(c.req.raw)))?.url ?? null;
      } catch (e) {
        console.error("Klick nicht gespeichert:", e instanceof Error ? e.message : e);
        // Ziel trotzdem ermitteln, damit der Leser ankommt.
        const row = await c.env.DB.prepare(
          `SELECT l.url FROM messages m JOIN campaign_links l ON l.campaign_id = m.campaign_id AND l.idx = ? WHERE m.id = ?`,
        )
          .bind(idx, id)
          .first<{ url: string }>()
          .catch(() => null);
        target = row?.url ?? null;
      }
    }
    if (!target || !/^https?:\/\//i.test(target)) {
      return c.html(
        `<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link ungültig</title><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;color:#333"><h1 style="font-size:1.3rem">Link ungültig</h1><p>Dieser Link ist ungültig oder unvollständig. Bitte öffnen Sie ihn direkt aus der E-Mail.</p></body></html>`,
        404,
        { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" },
      );
    }
    return new Response(null, {
      status: 302,
      headers: { Location: target, "Cache-Control": "no-store, private", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" },
    });
  });

  return app;
}
