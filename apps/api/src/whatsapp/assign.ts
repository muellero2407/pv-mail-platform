/**
 * WhatsApp-Postfach: Zuständigkeit je Gespräch.
 * Zuweisbar sind aktive Benutzer aus „Einstellungen → Benutzer“ (admin_users);
 * im Einrichtungsmodus (noch keine Benutzer angelegt) nur die angemeldete Person selbst.
 * Wer ein Gespräch zugewiesen bekommt (nicht man selbst), erhält eine kurze E-Mail.
 */
import type { Env } from "../env.js";
import type { MailProvider } from "../mail/mail-provider.js";
import { SendService } from "../mail/send-service.js";

export interface TeamMember {
  email: string;
  name: string | null;
}

export async function loadTeam(db: D1Database, me: string): Promise<TeamMember[]> {
  const rows = await db
    .prepare(`SELECT email, name FROM admin_users WHERE active = 1 ORDER BY lower(coalesce(name, email))`)
    .all<TeamMember>();
  if (rows.results.length) return rows.results;
  const total = (await db.prepare(`SELECT COUNT(*) AS n FROM admin_users`).first<{ n: number }>())?.n ?? 0;
  return total === 0 ? [{ email: me.toLowerCase(), name: null }] : [];
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

export async function notifyAssigned(
  env: Env,
  provider: MailProvider,
  input: { to: string; by: TeamMember; name: string; phone: string | null; preview: string | null; link: string },
): Promise<void> {
  const byName = input.by.name || input.by.email;
  const subject = `WhatsApp: ${input.name} wurde Ihnen zugewiesen`.slice(0, 200);
  const rows: [string, string][] = [
    ["Gespräch", input.name],
    ...(input.phone ? ([["Telefon", input.phone]] as [string, string][]) : []),
    ...(input.preview ? ([["Letzte Nachricht", input.preview]] as [string, string][]) : []),
    ["Zugewiesen von", byName],
  ];
  const hint = "Freie Antworten sind bis 24 Stunden nach der letzten Nachricht der Person möglich.";
  const text = [`${byName} hat Ihnen ein WhatsApp-Gespräch zugewiesen.`, "", ...rows.map(([k, v]) => `${k}: ${v}`), "", `Öffnen: ${input.link}`, "", hint].join("\n");
  const html = `<!doctype html><html lang="de"><body style="font-family:Arial,Helvetica,sans-serif;color:#1d2433">
<h2 style="font-size:18px">WhatsApp-Gespräch zugewiesen</h2>
<p style="font-size:14px">${esc(byName)} hat Ihnen ein Gespräch zugewiesen.</p>
<table cellpadding="6" cellspacing="0" style="border-collapse:collapse;font-size:14px">
${rows.map(([k, v]) => `<tr><td style="color:#5b6475;vertical-align:top;white-space:nowrap">${esc(k)}</td><td>${esc(v)}</td></tr>`).join("\n")}
</table>
<p><a href="${esc(input.link)}" style="display:inline-block;background:#25a35a;color:#fff;text-decoration:none;padding:10px 18px;border-radius:20px;font-size:14px">Gespräch öffnen</a></p>
<p style="font-size:13px;color:#5b6475">${esc(hint)}</p>
</body></html>`;
  try {
    const r = await new SendService(env, provider).sendEmail({ to: input.to, subject, text, html, kind: "transactional", contactId: null });
    if (r.status !== "sent") console.warn("WhatsApp-Zuweisung: Mail nicht gesendet:", r.status);
  } catch (e) {
    console.error("WhatsApp-Zuweisung: Mail fehlgeschlagen:", e instanceof Error ? e.message : String(e));
  }
}
