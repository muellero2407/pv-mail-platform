import { Hono, type Context } from "hono";
import { escapeHtml } from "../lib/encoding.js";
import { unsubscribeByMessage } from "../unsubscribe/service.js";
import { verifyUnsubscribeToken } from "../unsubscribe/token.js";
import type { AppEnv } from "../types.js";

/**
 * Öffentliche Abmeldung.
 * - GET  /u/:token → Bestätigungsseite. Meldet NICHT automatisch ab, weil Link-Scanner
 *                    (Virenschutz, Outlook Safe Links) Links vorab abrufen.
 * - POST /u/:token → Abmeldung. Body "List-Unsubscribe=One-Click" (RFC 8058, vom Mailprogramm)
 *                    oder Formular der Bestätigungsseite.
 */
export function unsubscribeRoutes() {
  const app = new Hono<AppEnv>();

  app.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
    c.header("X-Robots-Tag", "noindex, nofollow");
    c.header("Referrer-Policy", "no-referrer");
  });

  app.get("/:token", async (c) => {
    const messageId = await verify(c);
    if (!messageId) return c.html(page("Link ungültig", "<p>Dieser Abmeldelink ist ungültig oder unvollständig.</p>"), 400);
    const token = escapeHtml(c.req.param("token"));
    return c.html(
      page(
        "Newsletter abbestellen",
        `<p>Möchten Sie keine weiteren E-Mails von uns erhalten?</p>
         <form method="post" action="/u/${token}">
           <input type="hidden" name="confirm" value="1">
           <button type="submit">Jetzt abmelden</button>
         </form>`,
      ),
    );
  });

  app.post("/:token", async (c) => {
    const messageId = await verify(c);
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const oneClick = form["List-Unsubscribe"] === "One-Click";

    if (!messageId) {
      return oneClick ? c.text("invalid token", 400) : c.html(page("Link ungültig", "<p>Dieser Abmeldelink ist ungültig.</p>"), 400);
    }

    const result = await unsubscribeByMessage(c.env.DB, messageId, oneClick ? "one_click" : "unsubscribe_page", {
      ip: c.req.header("cf-connecting-ip") ?? null,
      userAgent: c.req.header("user-agent") ?? null,
    });

    if (oneClick) return result.found ? c.text("unsubscribed", 200) : c.text("not found", 404);
    if (!result.found) return c.html(page("Link ungültig", "<p>Dieser Abmeldelink ist nicht mehr gültig.</p>"), 404);
    return c.html(
      page(
        "Abmeldung erfolgreich",
        "<p>Sie wurden abgemeldet und erhalten von uns keine weiteren Newsletter.</p>",
      ),
    );
  });

  return app;
}

async function verify(c: Context<AppEnv>): Promise<string | null> {
  const secret = c.env.UNSUBSCRIBE_SECRET;
  if (!secret) throw new Error("UNSUBSCRIBE_SECRET ist nicht gesetzt.");
  return verifyUnsubscribeToken(secret, c.req.param("token") ?? "");
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${escapeHtml(title)}</title>
<style>
 body{font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#f5f6f8;color:#1d2433;margin:0}
 main{max-width:480px;margin:12vh auto;background:#fff;padding:32px;border-radius:12px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
 h1{font-size:1.4rem;margin-top:0} button{background:#1d4ed8;color:#fff;border:0;border-radius:8px;padding:12px 20px;font-size:1rem;cursor:pointer}
 button:hover{background:#1e40af}
</style></head>
<body><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`;
}
