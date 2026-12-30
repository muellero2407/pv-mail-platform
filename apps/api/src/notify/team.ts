/**
 * Persönliche Benachrichtigungen an Teammitglieder – ein Weg für alle Mail-Arten:
 *  - Abwesenheit: geht an die Vertretung (wenn eingetragen, aktiv und selbst nicht abwesend), sonst entfällt sie;
 *  - Ruhezeit: wird in `user_notifications` gesammelt und nach der Ruhezeit in EINER Mail verschickt (flushQueued);
 *  - sonst sofort.
 * Empfänger = aktive Benutzer aus „Einstellungen → Benutzer“; im Einrichtungsmodus (keine Benutzer angelegt)
 * alle, die schon persönliche Einstellungen gespeichert haben (mit allen Rechten).
 */
import { ALL_PERMISSIONS, isAway, isQuiet, normalizeUserPrefs, resolveRole, roleGrants, type Permission, type UserPrefs } from "@pv/shared";
import { loadRoles } from "../auth/users.js";
import type { Env } from "../env.js";
import type { MailProvider } from "../mail/mail-provider.js";
import { SendService } from "../mail/send-service.js";
import { loadAllUserPrefs } from "../auth/user-prefs.js";
import { newId } from "../lib/ids.js";

export interface TeamMember {
  email: string;
  name: string | null;
  permissions: readonly Permission[];
  prefs: UserPrefs;
}

export interface Notice {
  kind: string;
  subject: string;
  /** Einleitungssatz. */
  intro: string;
  /** Zeilen Bezeichnung → Wert. */
  rows?: [string, string][];
  /** Längerer Text (z. B. Nachricht), wird als Kasten gezeigt. */
  quote?: string | null;
  /** Pfad im Cockpit ab „#/…“ (Link wird mit ADMIN_BASE_URL gebaut). */
  path?: string | null;
  /** Fertiger Link (statt path), z. B. aus der aktuellen Anfrage. */
  url?: string | null;
  linkLabel?: string;
}

export interface NotifyContext {
  env: Env;
  provider: () => MailProvider;
  prefs: Map<string, UserPrefs>;
  members: TeamMember[];
  now: Date;
}

const FOOTER = "Einstellen oder abbestellen: Einstellungen → Meine Benachrichtigungen.";

export async function loadTeamMembers(db: D1Database, prefs: Map<string, UserPrefs>): Promise<TeamMember[]> {
  const rows = await db.prepare(`SELECT email, name, role, active FROM admin_users`).all<{ email: string; name: string | null; role: string; active: number }>();
  if (rows.results.length) {
    const roles = await loadRoles(db);
    return rows.results
      .filter((r) => r.active)
      .map((r) => {
        const role = resolveRole(r.role, roles);
        return { email: r.email.toLowerCase(), name: r.name, permissions: role ? roleGrants(role) : [], prefs: prefs.get(r.email.toLowerCase()) ?? normalizeUserPrefs({}) };
      })
      .filter((m) => m.permissions.length > 0);
  }
  return [...prefs.entries()].map(([email, p]) => ({ email, name: null, permissions: ALL_PERMISSIONS, prefs: p }));
}

export async function notifyContext(env: Env, provider: () => MailProvider, now = new Date()): Promise<NotifyContext> {
  const prefs = await loadAllUserPrefs(env.DB);
  return { env, provider, prefs, members: await loadTeamMembers(env.DB, prefs), now };
}

export function adminLink(env: Env, path?: string | null): string | null {
  const base = (env.ADMIN_BASE_URL ?? "").replace(/\/+$/, "");
  return base && path ? `${base}/${path.replace(/^\/+/, "")}` : null;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

export function renderNotice(env: Env, n: Notice, note?: string): { text: string; html: string } {
  const link = n.url ?? adminLink(env, n.path);
  const rows = n.rows ?? [];
  const text = [
    ...(note ? [note, ""] : []),
    n.intro,
    ...(rows.length ? ["", ...rows.map(([k, v]) => `${k}: ${v}`)] : []),
    ...(n.quote ? ["", n.quote] : []),
    ...(link ? ["", `${n.linkLabel ?? "Öffnen"}: ${link}`] : []),
    "",
    FOOTER,
  ].join("\n");
  const html = `<!doctype html><html lang="de"><body style="font-family:Arial,Helvetica,sans-serif;color:#1d2433">
${note ? `<p style="font-size:13px;background:#fff3d6;padding:8px 12px;border-radius:6px">${esc(note)}</p>` : ""}
<p style="font-size:14px">${esc(n.intro)}</p>
${rows.length ? `<table cellpadding="5" cellspacing="0" style="border-collapse:collapse;font-size:14px">${rows.map(([k, v]) => `<tr><td style="color:#5b6475;vertical-align:top;white-space:nowrap">${esc(k)}</td><td>${esc(v)}</td></tr>`).join("")}</table>` : ""}
${n.quote ? `<div style="background:#f0f2f5;border-radius:8px;padding:10px 14px;font-size:14px;white-space:pre-wrap;margin-top:10px">${esc(n.quote)}</div>` : ""}
${link ? `<p><a href="${esc(link)}" style="display:inline-block;background:#4f9a14;color:#fff;text-decoration:none;padding:10px 18px;border-radius:20px;font-size:14px">${esc(n.linkLabel ?? "Im Cockpit öffnen")}</a></p>` : ""}
<p style="font-size:12px;color:#5b6475">${esc(FOOTER)}</p>
</body></html>`;
  return { text, html };
}

async function sendMail(ctx: NotifyContext, to: string, subject: string, text: string, html: string): Promise<boolean> {
  try {
    const r = await new SendService(ctx.env, ctx.provider()).sendEmail({ to, subject: subject.slice(0, 200), text, html, kind: "transactional", contactId: null });
    if (r.status !== "sent") console.warn("Benachrichtigung nicht gesendet:", r.status);
    return r.status === "sent";
  } catch (e) {
    console.error("Benachrichtigung fehlgeschlagen:", e instanceof Error ? e.message : String(e));
    return false;
  }
}

const prefsOf = (ctx: NotifyContext, email: string) => ctx.prefs.get(email.toLowerCase()) ?? normalizeUserPrefs({});
const memberOf = (ctx: NotifyContext, email: string) => ctx.members.find((m) => m.email === email.toLowerCase());

/** Wer bekommt die Mail für `email` gerade? null = niemand (abwesend ohne verfügbare Vertretung). */
export function resolveRecipient(ctx: NotifyContext, email: string): { to: string; deputyFor: string | null } | null {
  const e = email.toLowerCase();
  const p = prefsOf(ctx, e);
  if (!isAway(p, ctx.now)) return { to: e, deputyFor: null };
  const d = p.deputy;
  if (!d || d === e) return null;
  // Vertretung muss im Team sein (im Einrichtungsmodus genügt die Adresse) und selbst anwesend.
  if (ctx.members.length && !memberOf(ctx, d)) return null;
  if (isAway(prefsOf(ctx, d), ctx.now)) return null;
  return { to: d, deputyFor: e };
}

export async function deliverNotice(ctx: NotifyContext, email: string, n: Notice): Promise<"sent" | "queued" | "skipped" | "failed"> {
  const r = resolveRecipient(ctx, email);
  if (!r) return "skipped";
  const forName = r.deputyFor ? memberOf(ctx, r.deputyFor)?.name || r.deputyFor : null;
  const subject = forName ? `[Vertretung für ${forName}] ${n.subject}` : n.subject;
  const note = forName ? `Sie bekommen diese Mail als Vertretung für ${forName} (abwesend).` : undefined;
  const { text, html } = renderNotice(ctx.env, n, note);
  if (isQuiet(prefsOf(ctx, r.to), ctx.now)) {
    const body = [note, n.intro, ...(n.rows ?? []).map(([k, v]) => `${k}: ${v}`), n.quote ? n.quote.slice(0, 500) : null].filter(Boolean).join("\n");
    await ctx.env.DB.prepare(`INSERT INTO user_notifications (id, email, kind, subject, body_text, link, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .bind(newId(), r.to, n.kind, subject.slice(0, 200), body, n.url ?? adminLink(ctx.env, n.path), ctx.now.toISOString())
      .run();
    return "queued";
  }
  return (await sendMail(ctx, r.to, subject, text, html)) ? "sent" : "failed";
}

/** Nach der Ruhezeit: gesammelte Benachrichtigungen je Person in einer Mail. */
export async function flushQueued(ctx: NotifyContext): Promise<number> {
  const db = ctx.env.DB;
  const pending = await db
    .prepare(`SELECT email, COUNT(*) AS n FROM user_notifications INDEXED BY idx_user_notifications_pending WHERE sent_at IS NULL GROUP BY email`)
    .all<{ email: string; n: number }>();
  let sent = 0;
  for (const { email } of pending.results) {
    if (isQuiet(prefsOf(ctx, email), ctx.now)) continue;
    const rows = await db
      .prepare(
        `SELECT id, subject, body_text, link, created_at FROM user_notifications INDEXED BY idx_user_notifications_pending
         WHERE email = ? AND sent_at IS NULL ORDER BY created_at LIMIT 50`,
      )
      .bind(email)
      .all<{ id: string; subject: string; body_text: string; link: string | null; created_at: string }>();
    if (!rows.results.length) continue;
    const ids = rows.results.map((r) => r.id);
    // Erst als gesendet markieren (überlappende Takte), dann senden.
    const claim = await db
      .prepare(`UPDATE user_notifications SET sent_at = ? WHERE id IN (${ids.map(() => "?").join(",")}) AND sent_at IS NULL`)
      .bind(ctx.now.toISOString(), ...ids)
      .run();
    if (claim.meta.changes !== ids.length) continue;
    const when = (iso: string) => new Date(iso).toLocaleString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    const subject = rows.results.length === 1 ? rows.results[0]!.subject : `${rows.results.length} Benachrichtigungen aus Ihrer Ruhezeit`;
    const text = [
      `Während Ihrer Ruhezeit ist Folgendes angefallen:`,
      "",
      ...rows.results.flatMap((r) => [`■ ${when(r.created_at)} – ${r.subject}`, r.body_text, ...(r.link ? [r.link] : []), ""]),
      FOOTER,
    ].join("\n");
    const html = `<!doctype html><html lang="de"><body style="font-family:Arial,Helvetica,sans-serif;color:#1d2433">
<p style="font-size:14px">Während Ihrer Ruhezeit ist Folgendes angefallen:</p>
${rows.results
  .map(
    (r) => `<div style="border-left:3px solid #4f9a14;padding:4px 12px;margin:12px 0">
<div style="font-size:12px;color:#5b6475">${esc(when(r.created_at))}</div>
<div style="font-size:14px;font-weight:bold">${esc(r.subject)}</div>
<div style="font-size:13px;white-space:pre-wrap">${esc(r.body_text)}</div>
${r.link ? `<a href="${esc(r.link)}" style="font-size:13px">Öffnen</a>` : ""}</div>`,
  )
  .join("\n")}
<p style="font-size:12px;color:#5b6475">${esc(FOOTER)}</p>
</body></html>`;
    if (await sendMail(ctx, email, subject, text, html)) sent++;
  }
  // Gesendete älter als 30 Tage aufräumen – nur wenn ohnehin etwas anstand.
  if (pending.results.length) await db.prepare(`DELETE FROM user_notifications WHERE sent_at IS NOT NULL AND sent_at < ?`).bind(new Date(ctx.now.getTime() - 30 * 86_400_000).toISOString()).run();
  return sent;
}
