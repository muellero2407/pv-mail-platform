import { DEFAULT_NPS_QUESTION, SURVEY_COMMENT_MAX } from "@pv/shared";
import { Hono, type Context } from "hono";
import { escapeHtml } from "../lib/encoding.js";
import { publicPage } from "../lib/public-page.js";
import { loadResponse, loadSurveyMessage, loadSurveySettings, saveResponse, type SurveyMessage } from "../survey/store.js";
import { verifySurveyToken } from "../survey/token.js";
import type { AppEnv } from "../types.js";

/** Antworten werden bis so viele Tage nach dem Versand angenommen. */
const OPEN_DAYS = 180;

const CSS = `
 .scale{display:grid;grid-template-columns:repeat(11,1fr);gap:4px;margin:8px 0 4px}
 .scale label{position:relative}
 .scale input{position:absolute;opacity:0;inset:0}
 .scale span{display:flex;align-items:center;justify-content:center;height:44px;border:1px solid #bbb;border-radius:4px;font-weight:700;cursor:pointer;background:#fff}
 .scale input:checked+span{background:#4f9a14;border-color:#4f9a14;color:#fff}
 .scale input:focus-visible+span{outline:3px solid #6FC724;outline-offset:2px}
 .ends{display:flex;justify-content:space-between;font-size:.8rem;color:#666;margin-bottom:16px}
 textarea{width:100%;box-sizing:border-box;min-height:110px;padding:10px;border:1px solid #bbb;border-radius:6px;font:inherit}
 .review{display:inline-block;margin-top:8px;background:#4f9a14;color:#fff;text-decoration:none;border-radius:24px;padding:12px 24px;font-weight:700}
 .test{background:#fff7e0;border-left:4px solid #e0a100;padding:8px 12px}
 @media (max-width:420px){.scale{gap:2px}.scale span{height:38px;font-size:.9rem}}`;

/**
 * Öffentliche Antwortseite der Zufriedenheitsumfrage.
 * - GET  /f/umfrage/:token?s=0..10 → Seite mit vorausgewählter Zahl und Kommentarfeld. Speichert NICHTS
 *                                    (Link-Scanner rufen jeden Link der Mail ab).
 * - POST /f/umfrage/:token         → Antwort speichern (score, comment), Dankesseite.
 */
export function surveyRoutes() {
  const app = new Hono<AppEnv>();

  app.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
    c.header("X-Robots-Tag", "noindex, nofollow");
    c.header("Referrer-Policy", "no-referrer");
  });

  app.get("/:token", async (c) => {
    const state = await load(c);
    if ("error" in state) return c.html(publicPage(state.title, `<p>${state.error}</p>`, CSS), state.status);
    const prev = state.msg.kind === "test" ? null : await loadResponse(c.env.DB, state.msg.id);
    const q = Number(c.req.query("s"));
    const selected = Number.isInteger(q) && q >= 0 && q <= 10 ? q : (prev?.score ?? null);
    const question = await surveyQuestion(c.env.DB, state.msg.campaign_id);
    return c.html(publicPage("Ihre Meinung", form(c.req.param("token"), selected, prev?.comment ?? "", state.msg.kind === "test", !!prev, question), CSS));
  });

  app.post("/:token", async (c) => {
    const state = await load(c);
    if ("error" in state) return c.html(publicPage(state.title, `<p>${state.error}</p>`, CSS), state.status);
    const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const score = Number(body.score);
    const comment = typeof body.comment === "string" ? body.comment.slice(0, SURVEY_COMMENT_MAX + 100) : "";
    const token = c.req.param("token");
    if (!Number.isInteger(score) || score < 0 || score > 10) {
      return c.html(publicPage("Ihre Meinung", `<p class="test" role="alert">Bitte wählen Sie eine Zahl von 0 bis 10.</p>${form(token, null, comment, state.msg.kind === "test", false, await surveyQuestion(c.env.DB, state.msg.campaign_id))}`, CSS), 400);
    }
    const settings = await loadSurveySettings(c.env.DB);
    let category: "promoter" | "passive" | "detractor" = score >= 9 ? "promoter" : score >= 7 ? "passive" : "detractor";
    const isTest = state.msg.kind === "test";
    if (!isTest) category = (await saveResponse(c.env.DB, state.msg, score, comment)).category;
    const thanks = category === "promoter" ? settings.thanksPromoter : category === "passive" ? settings.thanksPassive : settings.thanksDetractor;
    // Bitte um Bewertung an ALLE, die antworten (Google untersagt, nur Zufriedene gezielt zu fragen).
    const review = settings.reviewUrl
      ? `<p style="margin-top:24px">Möchten Sie Ihre Erfahrung auch mit anderen teilen? Darüber freuen wir uns – egal wie Ihre Bewertung ausfällt.</p>
         <a class="review" href="${escapeHtml(settings.reviewUrl)}" target="_blank" rel="noopener">Bewertung auf Google schreiben</a>`
      : "";
    return c.html(
      publicPage(
        "Vielen Dank!",
        `${isTest ? `<p class="test">Testmail – diese Antwort wurde nicht gespeichert.</p>` : ""}
         <p>${escapeHtml(thanks)}</p>${review}
         <p class="muted" style="margin-top:24px"><a href="/f/umfrage/${escapeHtml(token)}">Antwort ändern</a></p>`,
        CSS,
      ),
    );
  });

  return app;
}

async function load(c: Context<AppEnv>): Promise<{ msg: SurveyMessage } | { error: string; title: string; status: 400 | 404 | 410 }> {
  const secret = c.env.UNSUBSCRIBE_SECRET;
  if (!secret) throw new Error("UNSUBSCRIBE_SECRET ist nicht gesetzt.");
  const id = await verifySurveyToken(secret, c.req.param("token") ?? "");
  if (!id) return { error: "Dieser Link ist ungültig oder unvollständig.", title: "Link ungültig", status: 400 };
  const msg = await loadSurveyMessage(c.env.DB, id);
  if (!msg || (msg.kind !== "test" && !msg.contact_id) || !["campaign", "automation", "test"].includes(msg.kind)) {
    return { error: "Dieser Link ist nicht mehr gültig.", title: "Link ungültig", status: 404 };
  }
  const created = await c.env.DB.prepare(`SELECT created_at FROM messages WHERE id = ?`).bind(id).first<{ created_at: string }>();
  if (created && Date.parse(created.created_at) < Date.now() - OPEN_DAYS * 86_400_000) {
    return { error: "Diese Umfrage ist abgeschlossen. Vielen Dank für Ihr Interesse!", title: "Umfrage beendet", status: 410 };
  }
  return { msg };
}

/** Frage aus dem Baustein „Zufriedenheit“ der Mail (sonst die Standardfrage). */
async function surveyQuestion(db: D1Database, campaignId: string | null): Promise<string> {
  if (!campaignId) return DEFAULT_NPS_QUESTION;
  const t = await db
    .prepare(`SELECT t.design_json FROM campaigns c JOIN templates t ON t.id = c.template_id WHERE c.id = ?`)
    .bind(campaignId)
    .first<{ design_json: string | null }>();
  try {
    const blocks = (JSON.parse(t?.design_json ?? "{}") as { blocks?: { type?: string; question?: unknown }[] }).blocks ?? [];
    const q = blocks.find((b) => b.type === "nps")?.question;
    return typeof q === "string" && q.trim() ? q.trim().slice(0, 300) : DEFAULT_NPS_QUESTION;
  } catch {
    return DEFAULT_NPS_QUESTION;
  }
}

function form(token: string, selected: number | null, comment: string, isTest: boolean, answered: boolean, question: string): string {
  const cells = Array.from(
    { length: 11 },
    (_, s) => `<label><input type="radio" name="score" value="${s}"${s === selected ? " checked" : ""} required aria-label="${s}"><span>${s}</span></label>`,
  ).join("");
  return `${isTest ? `<p class="test">Testmail – Antworten werden nicht gespeichert.</p>` : ""}
    ${answered ? `<p class="ok">Sie haben bereits geantwortet. Sie können Ihre Antwort hier ändern.</p>` : ""}
    <form method="post" action="/f/umfrage/${escapeHtml(token)}">
      <fieldset><legend>${escapeHtml(question)}</legend>
        <div class="scale">${cells}</div>
        <div class="ends"><span>0 = gar nicht</span><span>10 = auf jeden Fall</span></div>
      </fieldset>
      <label for="comment"><strong>Was können Sie uns noch sagen?</strong> <small class="muted">(freiwillig)</small></label>
      <textarea id="comment" name="comment" maxlength="${SURVEY_COMMENT_MAX}" placeholder="Was hat Ihnen gefallen, was können wir besser machen?">${escapeHtml(comment)}</textarea>
      <p><button type="submit">Antwort senden</button></p>
    </form>`;
}
