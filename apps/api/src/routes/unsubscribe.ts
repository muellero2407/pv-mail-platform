import { FREQUENCIES, FREQUENCY_LABEL, isUnsubscribeReason, UNSUBSCRIBE_REASONS, type NewsletterTopic } from "@pv/shared";
import { Hono, type Context } from "hono";
import { escapeHtml } from "../lib/encoding.js";
import { publicPage as page } from "../lib/public-page.js";
import { loadContactPreferences, loadTopics, saveContactPreferences, type ContactPreferences } from "../preferences/store.js";
import { unsubscribeByMessage } from "../unsubscribe/service.js";
import { verifyUnsubscribeToken } from "../unsubscribe/token.js";
import type { AppEnv } from "../types.js";

/**
 * Öffentliche Abmeldung und Newsletter-Einstellungen („Themenwahl statt Abmeldung“).
 * - GET  /u/:token              → Seite mit Einstellungen (Themen, Häufigkeit, Pause) und „Ganz abmelden“.
 *                                 Ändert NICHTS (Link-Scanner rufen Links vorab ab).
 * - POST /u/:token              → Abmeldung. Body "List-Unsubscribe=One-Click" (RFC 8058, vom Mailprogramm)
 *                                 oder Formular der Seite (confirm=1, optional reason).
 * - POST /u/:token/preferences  → Einstellungen speichern (bleibt angemeldet).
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
    const state = await recipientState(c.env.DB, messageId);
    if (state.kind === "unsubscribed") {
      return c.html(page("Sie sind abgemeldet", "<p>Sie erhalten von uns keine Newsletter mehr. Es ist nichts weiter zu tun.</p>"));
    }
    const prefs = state.kind === "active" ? preferencesForm(token, state.topics, state.prefs, c.req.query("saved") === "1") : "";
    return c.html(page(state.kind === "active" ? "Ihre Newsletter-Einstellungen" : "Newsletter abbestellen", prefs + unsubscribeForm(token, state.kind === "active")));
  });

  app.post("/:token/preferences", async (c) => {
    const messageId = await verify(c);
    if (!messageId) return c.html(page("Link ungültig", "<p>Dieser Link ist ungültig.</p>"), 400);
    const state = await recipientState(c.env.DB, messageId);
    if (state.kind !== "active") return c.redirect(`/u/${encodeURIComponent(c.req.param("token"))}`, 303);
    const form = await c.req.parseBody({ all: true }).catch(() => ({}) as Record<string, unknown>);
    const on = new Set(([] as unknown[]).concat(form.topic ?? []).filter((x): x is string => typeof x === "string"));
    const freq = form.frequency;
    await saveContactPreferences(
      c.env.DB,
      state.contactId,
      {
        topicsOff: state.topics.filter((t) => !on.has(t.id)).map((t) => t.id),
        frequency: freq === "pause" ? state.prefs.frequency : freq,
        pause: freq === "pause" ? (state.prefs.pausedUntil ? undefined : true) : false,
      },
      { by: "recipient", messageId, campaignId: state.campaignId },
    );
    return c.redirect(`/u/${encodeURIComponent(c.req.param("token"))}?saved=1`, 303);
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
      reason: !oneClick && isUnsubscribeReason(form.reason) ? form.reason : null,
    });

    if (oneClick) return result.found ? c.text("unsubscribed", 200) : c.text("not found", 404);
    if (!result.found) return c.html(page("Link ungültig", "<p>Dieser Abmeldelink ist nicht mehr gültig.</p>"), 404);
    return c.html(
      page(
        "Abmeldung erfolgreich",
        "<p>Sie wurden abgemeldet und erhalten von uns keine weiteren Newsletter.</p><p class=\"muted\">Schade, dass Sie gehen – danke für Ihr Interesse.</p>",
      ),
    );
  });

  return app;
}

type RecipientState =
  | { kind: "active"; contactId: string; campaignId: string | null; topics: NewsletterTopic[]; prefs: ContactPreferences }
  | { kind: "unsubscribed" }
  /** Kontakt unbekannt/gelöscht oder ohne Newsletter-Grundlage: nur Abmelden anbieten. */
  | { kind: "basic" };

async function recipientState(db: D1Database, messageId: string): Promise<RecipientState> {
  const m = await db
    .prepare(
      `SELECT m.channel, m.address, m.contact_id, m.campaign_id, c.status, c.marketing_basis,
              EXISTS (SELECT 1 FROM suppressions s WHERE s.channel = m.channel AND s.address = m.address) AS suppressed
       FROM messages m LEFT JOIN contacts c ON c.id = m.contact_id WHERE m.id = ?`,
    )
    .bind(messageId)
    .first<{ channel: string; contact_id: string | null; campaign_id: string | null; status: string | null; marketing_basis: string | null; suppressed: number }>();
  if (!m) return { kind: "basic" };
  if (m.suppressed) return { kind: "unsubscribed" };
  const active = m.status === "subscribed" || (m.marketing_basis === "existing_customer" && (m.status === "none" || m.status === "pending"));
  if (!m.contact_id || !active || m.channel !== "email") return { kind: "basic" };
  const [topics, prefs] = await Promise.all([loadTopics(db), loadContactPreferences(db, m.contact_id)]);
  if (!prefs) return { kind: "basic" };
  return { kind: "active", contactId: m.contact_id, campaignId: m.campaign_id, topics, prefs };
}

function preferencesForm(token: string, topics: NewsletterTopic[], prefs: ContactPreferences, saved: boolean): string {
  const off = new Set(prefs.topicsOff);
  const fmt = (iso: string) => new Date(iso).toLocaleDateString("de-DE", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Berlin" });
  const topicRows = topics
    .map(
      (t) => `<label class="opt"><input type="checkbox" name="topic" value="${escapeHtml(t.id)}"${off.has(t.id) ? "" : " checked"}>
        <span><strong>${escapeHtml(t.name)}</strong>${t.description ? `<small>${escapeHtml(t.description)}</small>` : ""}</span></label>`,
    )
    .join("");
  const current = prefs.pausedUntil ? "pause" : prefs.frequency;
  const freqRows = [
    ...FREQUENCIES.map((f) => ({ v: f as string, label: FREQUENCY_LABEL[f] })),
    { v: "pause", label: prefs.pausedUntil ? `Pausiert bis ${fmt(prefs.pausedUntil)}` : "3 Monate pausieren" },
  ]
    .map((o) => `<label class="opt"><input type="radio" name="frequency" value="${o.v}"${o.v === current ? " checked" : ""}><span>${escapeHtml(o.label)}</span></label>`)
    .join("");
  return `${saved ? `<p class="ok" role="status">✓ Ihre Einstellungen sind gespeichert.</p>` : ""}
    <p>Sie müssen sich nicht ganz abmelden: Wählen Sie einfach, worüber und wie oft wir Ihnen schreiben.</p>
    <form method="post" action="/u/${token}/preferences">
      ${topics.length ? `<fieldset><legend>Diese Themen interessieren mich</legend>${topicRows}</fieldset>` : ""}
      <fieldset><legend>So oft möchte ich Post bekommen</legend>${freqRows}</fieldset>
      <button type="submit">Einstellungen speichern</button>
    </form>`;
}

function unsubscribeForm(token: string, withPrefs: boolean): string {
  const reasons = Object.entries(UNSUBSCRIBE_REASONS)
    .map(([k, label]) => `<label class="opt"><input type="radio" name="reason" value="${k}"><span>${escapeHtml(label)}</span></label>`)
    .join("");
  const form = `<form method="post" action="/u/${token}">
      <input type="hidden" name="confirm" value="1">
      <fieldset><legend>Warum möchten Sie sich abmelden? <small>(freiwillig)</small></legend>${reasons}</fieldset>
      <button type="submit" class="${withPrefs ? "secondary" : ""}">Jetzt abmelden</button>
    </form>`;
  return withPrefs
    ? `<details class="leave"><summary>Ich möchte gar keine Newsletter mehr bekommen</summary>${form}</details>`
    : `<p>Möchten Sie keine weiteren E-Mails von uns erhalten?</p>${form}`;
}

async function verify(c: Context<AppEnv>): Promise<string | null> {
  const secret = c.env.UNSUBSCRIBE_SECRET;
  if (!secret) throw new Error("UNSUBSCRIBE_SECRET ist nicht gesetzt.");
  return verifyUnsubscribeToken(secret, c.req.param("token") ?? "");
}
