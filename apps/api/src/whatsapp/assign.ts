/**
 * WhatsApp-Postfach: Zuständigkeit je Gespräch.
 * Zuweisbar sind aktive Benutzer aus „Einstellungen → Benutzer“ (admin_users);
 * im Einrichtungsmodus (noch keine Benutzer angelegt) nur die angemeldete Person selbst.
 * Wer ein Gespräch zugewiesen bekommt (nicht man selbst), erhält eine kurze E-Mail.
 */
import type { Env } from "../env.js";
import type { MailProvider } from "../mail/mail-provider.js";
import { isAway } from "@pv/shared";
import { loadAllUserPrefs } from "../auth/user-prefs.js";
import { deliverNotice, notifyContext } from "../notify/team.js";

export interface TeamMember {
  email: string;
  name: string | null;
  /** Abwesend bis einschließlich (JJJJ-MM-TT), wenn gerade im Urlaub. */
  awayUntil?: string | null;
}

export async function loadTeam(db: D1Database, me: string, now = new Date()): Promise<TeamMember[]> {
  const rows = await db
    .prepare(`SELECT email, name FROM admin_users WHERE active = 1 ORDER BY lower(coalesce(name, email))`)
    .all<TeamMember>();
  const total = rows.results.length ? 1 : ((await db.prepare(`SELECT COUNT(*) AS n FROM admin_users`).first<{ n: number }>())?.n ?? 0);
  const team = rows.results.length ? rows.results : total === 0 ? [{ email: me.toLowerCase(), name: null }] : [];
  const prefs = await loadAllUserPrefs(db);
  return team.map((m) => {
    const p = prefs.get(m.email.toLowerCase());
    return { ...m, awayUntil: p && isAway(p, now) ? p.awayUntil : null };
  });
}

export async function notifyAssigned(
  env: Env,
  provider: MailProvider,
  input: { to: string; by: TeamMember; name: string; phone: string | null; preview: string | null; link: string },
): Promise<void> {
  const byName = input.by.name || input.by.email;
  try {
    // Abwesenheit (→ Vertretung) und Ruhezeit (→ gesammelt) regelt deliverNotice.
    const ctx = await notifyContext(env, () => provider);
    await deliverNotice(ctx, input.to, {
      kind: "wa_assigned",
      subject: `WhatsApp: ${input.name} wurde Ihnen zugewiesen`,
      intro: `${byName} hat Ihnen ein WhatsApp-Gespräch zugewiesen. Freie Antworten sind bis 24 Stunden nach der letzten Nachricht der Person möglich.`,
      rows: [
        ["Gespräch", input.name],
        ...(input.phone ? ([["Telefon", input.phone]] as [string, string][]) : []),
        ...(input.preview ? ([["Letzte Nachricht", input.preview]] as [string, string][]) : []),
        ["Zugewiesen von", byName],
      ],
      url: input.link,
      linkLabel: "Gespräch öffnen",
    });
  } catch (e) {
    console.error("WhatsApp-Zuweisung: Mail fehlgeschlagen:", e instanceof Error ? e.message : String(e));
  }
}
