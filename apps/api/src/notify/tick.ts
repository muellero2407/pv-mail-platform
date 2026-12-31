/**
 * Minuten-Takt für persönliche Benachrichtigungen (nur Admin-Worker):
 *  1. Ereignisse ab Lesemarke `team_notify_cursor` (rowid in events): neue Anfrage, Kontakt heiß, kritische Bewertung,
 *     Newsletter versendet / A/B-Test entschieden → an alle, die das in „Meine Benachrichtigungen“ eingeschaltet haben.
 *  2. Störungen (alle 10 Minuten): Photovate-Abgleich, Datensicherung, Werbekonten, Photovate-Übertragungen – nur neue.
 *  3. Gesammelte Mails aus der Ruhezeit verschicken.
 *  4. Tageszusammenfassung „Heute zu tun“ zur gewählten Stunde (nur wenn etwas zu tun ist).
 * Ohne eingeschaltete Mail-Arten liest der Takt nur die Einstellungen und rückt die Lesemarke vor.
 */
import { LEAD_SOURCE_LABEL, NPS_CATEGORY_LABEL, berlinClock, isAway, isQuiet, type UserPrefs } from "@pv/shared";
import type { Env } from "../env.js";
import type { MailProvider } from "../mail/mail-provider.js";
import { createMailProvider } from "../mail/factory.js";
import { distanceKm, loadOriginPlz } from "../enrichment/engine.js";
import { loadTodos, type Todos } from "../workspace/todos.js";
import { SendService } from "../mail/send-service.js";
import { deliverNotice, flushQueued, notifyContext, renderNotice, resolveRecipient, type Notice, type NotifyContext, type TeamMember } from "./team.js";

const CURSOR_KEY = "team_notify_cursor";
const ALERT_KEY = "team_alert_state";
const DIGEST_KEY = "team_digest_sent";
const ALERT_EVERY_MS = 10 * 60_000;
const EVENT_TYPES = ["lead.received", "contact.score_hot", "survey.answered", "campaign.sent", "campaign.ab_decided"] as const;

async function getSetting<T>(db: D1Database, key: string): Promise<T | null> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(key).first<{ value: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return null;
  }
}
async function setSetting(db: D1Database, key: string, value: unknown, iso: string) {
  await db
    .prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .bind(key, JSON.stringify(value), iso)
    .run();
}

const can = (m: TeamMember, perm: "view" | "settings") => m.permissions.includes(perm === "settings" ? "settings:view" : "view");
const short = (s: string | null | undefined, n = 300) => (s ? (s.length > n ? `${s.slice(0, n - 1)}…` : s) : null);
const personName = (r: { first_name?: string | null; last_name?: string | null; company?: string | null }) =>
  [r.first_name, r.last_name].filter(Boolean).join(" ") || r.company || "(ohne Namen)";

export async function runTeamNotifyTick(env: Env, opts: { now?: Date; provider?: MailProvider } = {}): Promise<{ sent: number }> {
  if (env.WORKER_ROLE === "public") return { sent: 0 };
  const now = opts.now ?? new Date();
  const iso = now.toISOString();
  let mail: MailProvider | null = opts.provider ?? null;
  const ctx = await notifyContext(env, () => (mail ??= createMailProvider(env)), now);
  const db = env.DB;
  let sent = 0;

  // 1. Ereignisse
  const wants = ctx.members.some((m) => m.prefs.leadMail || m.prefs.hotMail || m.prefs.npsMail || m.prefs.newsletterMail);
  const cur = await getSetting<number>(db, CURSOR_KEY);
  if (cur === null || !wants) {
    // Erster Lauf bzw. niemand will Mails: nur Lesemarke auf den aktuellen Stand (keine Mails für Altes).
    const max = await db.prepare(`SELECT coalesce(max(rowid), 0) AS m FROM events`).first<{ m: number }>();
    if ((max?.m ?? 0) !== cur) await setSetting(db, CURSOR_KEY, max?.m ?? 0, iso);
  } else {
    const rows = await db
      .prepare(
        `SELECT rowid AS rid, type, contact_id, campaign_id, data FROM events
         WHERE rowid > ? AND type IN (${EVENT_TYPES.map(() => "?").join(",")}) ORDER BY rowid LIMIT 100`,
      )
      .bind(cur, ...EVENT_TYPES)
      .all<{ rid: number; type: string; contact_id: string | null; campaign_id: string | null; data: string | null }>();
    let cursor = cur;
    try {
      for (const e of rows.results) {
        cursor = e.rid;
        sent += await handleEvent(ctx, e).catch((err: unknown) => {
          console.error("Benachrichtigung zu Ereignis:", err instanceof Error ? err.message : String(err));
          return 0;
        });
      }
      if (rows.results.length < 100) {
        // Keine weiteren passenden Ereignisse: Lesemarke ans Ende, damit die nächste Abfrage klein bleibt.
        const max = await db.prepare(`SELECT coalesce(max(rowid), 0) AS m FROM events`).first<{ m: number }>();
        cursor = Math.max(cursor, max?.m ?? 0);
      }
    } finally {
      if (cursor !== cur) await setSetting(db, CURSOR_KEY, cursor, iso);
    }
  }

  // 2. Störungen
  if (ctx.members.some((m) => m.prefs.alertMail && can(m, "settings"))) sent += await checkAlerts(ctx, iso);

  // 3. Gesammelte Mails aus der Ruhezeit
  sent += await flushQueued(ctx);

  // 4. Tageszusammenfassung
  if (ctx.members.some((m) => m.prefs.digest !== "off")) sent += await sendDigests(ctx, iso);
  return { sent };
}

async function handleEvent(ctx: NotifyContext, e: { type: string; contact_id: string | null; campaign_id: string | null; data: string | null }): Promise<number> {
  const db = ctx.env.DB;
  let data: Record<string, unknown> = {};
  try {
    data = e.data ? (JSON.parse(e.data) as Record<string, unknown>) : {};
  } catch {
    data = {};
  }
  const send = async (pick: (m: TeamMember) => boolean, n: Notice) => {
    let count = 0;
    for (const m of ctx.members.filter(pick)) if ((await deliverNotice(ctx, m.email, n)) === "sent") count++;
    return count;
  };

  if (e.type === "lead.received") {
    if (data.isTest || typeof data.leadId !== "string") return 0;
    if (!ctx.members.some((m) => m.prefs.leadMail)) return 0;
    const lead = await db
      .prepare(
        `SELECT l.id, l.source, l.form_name, l.contact_data, l.raw_payload, l.contact_id,
                c.first_name, c.last_name, c.company, c.postal_code, c.city, c.distance_km, c.phone, c.email
         FROM leads l LEFT JOIN contacts c ON c.id = l.contact_id WHERE l.id = ?`,
      )
      .bind(data.leadId)
      .first<Record<string, string | number | null>>();
    if (!lead) return 0;
    const cd = (() => {
      try {
        return lead.contact_data ? (JSON.parse(String(lead.contact_data)) as Record<string, string | null>) : {};
      } catch {
        return {};
      }
    })();
    const raw = (() => {
      try {
        return lead.raw_payload ? (JSON.parse(String(lead.raw_payload)) as Record<string, unknown>) : {};
      } catch {
        return {};
      }
    })();
    const interests = lead.contact_id
      ? (
          await db
            .prepare(`SELECT substr(t.name, 12) AS name FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.contact_id = ? AND t.name LIKE 'Interesse: %'`)
            .bind(lead.contact_id)
            .all<{ name: string }>()
        ).results.map((r) => r.name)
      : [];
    const plz = (cd.postal_code ?? lead.postal_code ?? null) as string | null;
    let km = typeof lead.distance_km === "number" ? lead.distance_km : null;
    if (km === null && plz && /^\d{5}$/.test(plz)) km = await plzDistance(db, plz);
    const source = String(lead.source ?? "");
    const name = personName({ first_name: cd.first_name ?? (lead.first_name as string), last_name: cd.last_name ?? (lead.last_name as string), company: cd.company ?? (lead.company as string) });
    const place = [plz, cd.city ?? lead.city].filter(Boolean).join(" ");
    const n: Notice = {
      kind: "lead",
      subject: `Neue Anfrage: ${name}${interests.length ? ` (${interests.slice(0, 2).join(", ")})` : ""}`,
      intro: `Neue Anfrage über ${LEAD_SOURCE_LABEL[source] ?? source}${lead.form_name ? ` – ${lead.form_name}` : ""}.`,
      rows: [
        ["Name", name],
        ...(place ? ([["Ort", `${place}${km !== null ? ` (ca. ${Math.round(km)} km)` : ""}`]] as [string, string][]) : []),
        ...((cd.phone ?? lead.phone) ? ([["Telefon", String(cd.phone ?? lead.phone)]] as [string, string][]) : []),
        ...((cd.email ?? lead.email) ? ([["E-Mail", String(cd.email ?? lead.email)]] as [string, string][]) : []),
        ...(interests.length ? ([["Interessen", interests.join(", ")]] as [string, string][]) : []),
      ],
      quote: short(typeof raw.message === "string" ? raw.message : null, 600),
      path: `#/leads?anfrage=${lead.id}`,
      linkLabel: "Anfrage öffnen",
    };
    return send((m) => leadMatches(m.prefs, source, interests, km) && can(m, "view"), n);
  }

  if (e.type === "contact.score_hot" && e.contact_id) {
    if (!ctx.members.some((m) => m.prefs.hotMail)) return 0;
    const c = await db.prepare(`SELECT id, first_name, last_name, company, score, city FROM contacts WHERE id = ?`).bind(e.contact_id).first<Record<string, string | number | null>>();
    if (!c) return 0;
    const name = personName(c as { first_name: string; last_name: string; company: string });
    return send((m) => m.prefs.hotMail && can(m, "view"), {
      kind: "hot",
      subject: `Heißer Kontakt: ${name}`,
      intro: `${name} ist durch die letzten Aktionen „heiß“ geworden (Lead-Score ${c.score ?? "?"}).`,
      rows: c.city ? [["Ort", String(c.city)]] : [],
      path: `#/kontakte?kontakt=${c.id}`,
      linkLabel: "Kontakt öffnen",
    });
  }

  if (e.type === "survey.answered" && data.category === "detractor") {
    if (!ctx.members.some((m) => m.prefs.npsMail)) return 0;
    const r = await db
      .prepare(`SELECT s.score, s.comment, c.id, c.first_name, c.last_name, c.company, c.phone FROM survey_responses s JOIN contacts c ON c.id = s.contact_id WHERE s.id = ?`)
      .bind(String(data.responseId ?? ""))
      .first<Record<string, string | number | null>>();
    if (!r) return 0;
    const name = personName(r as { first_name: string; last_name: string; company: string });
    return send((m) => m.prefs.npsMail && can(m, "view"), {
      kind: "nps",
      subject: `Kritische Bewertung (${r.score}/10): ${name}`,
      intro: `${name} hat die Zufriedenheitsumfrage mit ${r.score} von 10 beantwortet (${NPS_CATEGORY_LABEL.detractor}).`,
      rows: r.phone ? [["Telefon", String(r.phone)]] : [],
      quote: short(r.comment as string | null, 800),
      path: `#/kontakte?kontakt=${r.id}`,
      linkLabel: "Kontakt öffnen",
    });
  }

  if ((e.type === "campaign.sent" || e.type === "campaign.ab_decided") && e.campaign_id) {
    if (!ctx.members.some((m) => m.prefs.newsletterMail)) return 0;
    const c = await db
      .prepare(`SELECT id, name, subject, recipients_total, automation_id FROM campaigns WHERE id = ?`)
      .bind(e.campaign_id)
      .first<{ id: string; name: string; subject: string | null; recipients_total: number | null; automation_id: string | null }>();
    if (!c || c.automation_id) return 0;
    const decided = e.type === "campaign.ab_decided";
    return send((m) => m.prefs.newsletterMail && can(m, "view"), {
      kind: "newsletter",
      subject: decided ? `A/B-Test entschieden: ${c.name}` : `Newsletter versendet: ${c.name}`,
      intro: decided
        ? `Beim Newsletter „${c.name}“ hat Variante ${String(data.winner ?? "?").toUpperCase()} gewonnen; der Rest der Zielgruppe bekommt jetzt diese Fassung.`
        : `Der Newsletter „${c.name}“ ist fertig versendet.`,
      rows: [...(c.subject ? ([["Betreff", c.subject]] as [string, string][]) : []), ...(c.recipients_total ? ([["Empfänger", String(c.recipients_total)]] as [string, string][]) : [])],
      path: `#/newsletter/${c.id}`,
      linkLabel: "Newsletter öffnen",
    });
  }
  return 0;
}

export function leadMatches(p: UserPrefs, source: string, interests: string[], km: number | null): boolean {
  if (!p.leadMail) return false;
  if (p.leadSources.length && !p.leadSources.includes(source)) return false;
  if (p.leadInterests.length) {
    const want = p.leadInterests.map((x) => x.toLowerCase());
    if (!interests.some((i) => want.includes(i.toLowerCase()))) return false;
  }
  if (p.leadMaxKm !== null && km !== null && km > p.leadMaxKm) return false;
  return true;
}

async function plzDistance(db: D1Database, plz: string): Promise<number | null> {
  const origin = await loadOriginPlz(db);
  const rows = await db.prepare(`SELECT plz, lat, lon FROM postal_codes WHERE plz IN (?, ?)`).bind(origin, plz).all<{ plz: string; lat: number; lon: number }>();
  const a = rows.results.find((r) => r.plz === origin);
  const b = rows.results.find((r) => r.plz === plz);
  return a && b ? distanceKm(a.lat, a.lon, b.lat, b.lon) : null;
}

// ---------- Störungen ----------
async function checkAlerts(ctx: NotifyContext, iso: string): Promise<number> {
  const db = ctx.env.DB;
  const state = (await getSetting<{ checkedAt?: string; keys?: string[] }>(db, ALERT_KEY)) ?? {};
  if (state.checkedAt && Date.parse(state.checkedAt) > ctx.now.getTime() - ALERT_EVERY_MS) return 0;
  const t = await loadTodos(db, "", ctx.now.getTime(), { offers: false });
  const items: { key: string; text: string }[] = [];
  if (t.syncProblem) items.push({ key: `sync:${t.syncProblem.started_at}`, text: `Photovate-Abgleich fehlgeschlagen (${t.syncProblem.status}).` });
  if (t.backupProblem) items.push({ key: `backup:${t.backupProblem.at}`, text: `Datensicherung fehlgeschlagen: ${t.backupProblem.message}` });
  for (const a of t.adAccountErrors as { platform: string; name: string; last_error: string }[])
    items.push({ key: `ads:${a.platform}:${a.name}:${a.last_error}`.slice(0, 200), text: `Werbekonto ${a.name}: ${short(a.last_error, 200)}` });
  if (t.crmWritesFailed.count) items.push({ key: `crm:${t.crmWritesFailed.count}`, text: `${t.crmWritesFailed.count} Übertragung(en) nach Photovate fehlgeschlagen (14 Tage).` });
  if (t.conversionsFailed) items.push({ key: `conv:${t.conversionsFailed}`, text: `${t.conversionsFailed} Conversion-Rückmeldung(en) fehlgeschlagen (14 Tage).` });
  const old = new Set(state.keys ?? []);
  const fresh = items.filter((i) => !old.has(i.key));
  await setSetting(db, ALERT_KEY, { checkedAt: iso, keys: items.map((i) => i.key) }, iso);
  if (!fresh.length || state.checkedAt === undefined) return 0; // erster Lauf: nur Ausgangsstand merken
  let sent = 0;
  for (const m of ctx.members.filter((x) => x.prefs.alertMail && can(x, "settings"))) {
    const r = await deliverNotice(ctx, m.email, {
      kind: "alert",
      subject: fresh.length === 1 ? `Störung im Marketing Cockpit: ${fresh[0]!.text.slice(0, 80)}` : `${fresh.length} Störungen im Marketing Cockpit`,
      intro: "Im Marketing Cockpit ist etwas schiefgegangen:",
      quote: fresh.map((f) => `• ${f.text}`).join("\n"),
      path: "#/",
      linkLabel: "Startseite öffnen",
    });
    if (r === "sent") sent++;
  }
  return sent;
}

// ---------- Tageszusammenfassung ----------
export function digestLines(t: Todos, m: TeamMember, mineUnread: number): string[] {
  const lines: string[] = [];
  const view = m.permissions.includes("view");
  const set = m.permissions.includes("settings:view");
  if (view && t.newLeads.count) lines.push(`${t.newLeads.count} neue Anfrage(n) seit gestern`);
  if (mineUnread) lines.push(`${mineUnread} WhatsApp-Gespräch(e) mit ungelesenen Nachrichten, die Ihnen zugewiesen sind`);
  else if (view && t.whatsappUnread) lines.push(`${t.whatsappUnread} WhatsApp-Gespräch(e) mit ungelesenen Nachrichten`);
  if (m.permissions.includes("offers:view") && t.appointmentsPending.count) lines.push(`${t.appointmentsPending.count} Terminnachricht(en) zur Freigabe`);
  if (m.permissions.includes("offers:view") && t.offersToFollowUp) lines.push(`${t.offersToFollowUp} offene(s) Angebot(e) noch nicht nachgefasst`);
  if (view && t.hotContacts) lines.push(`${t.hotContacts} Kontakt(e) in den letzten 7 Tagen „heiß“ geworden`);
  if (view && t.detractors) lines.push(`${t.detractors} kritische Bewertung(en) in den letzten 14 Tagen`);
  for (const s of t.scheduled as { name: string; scheduled_at: string }[])
    lines.push(`Geplanter Newsletter „${s.name}“ am ${new Date(s.scheduled_at).toLocaleString("de-DE", { timeZone: "Europe/Berlin", weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}`);
  for (const r of t.running) lines.push(r.status === "paused" ? `Newsletter „${r.name}“ ist angehalten` : r.abTesting ? `A/B-Test läuft: „${r.name}“` : `Newsletter „${r.name}“ wird gerade versendet`);
  if (view && t.registrationsReview) lines.push(`${t.registrationsReview} Registrierungsbestätigung(en) zu prüfen`);
  if (view && t.plantSuggestions) lines.push(`${t.plantSuggestions} Anlagen-Vorschläge zu prüfen`);
  if (set && t.syncProblem) lines.push("Photovate-Abgleich fehlgeschlagen");
  if (set && t.backupProblem) lines.push("Datensicherung fehlgeschlagen");
  if (set && t.crmWritesFailed.count) lines.push(`${t.crmWritesFailed.count} Übertragung(en) nach Photovate fehlgeschlagen`);
  if (set && t.conversionsFailed) lines.push(`${t.conversionsFailed} Conversion-Rückmeldung(en) fehlgeschlagen`);
  if (set && t.adAccountErrors.length) lines.push(`${t.adAccountErrors.length} Werbekonto/-konten mit Fehler`);
  return lines;
}

async function sendDigests(ctx: NotifyContext, iso: string): Promise<number> {
  const db = ctx.env.DB;
  const { date, weekday, minutes } = berlinClock(ctx.now);
  const sentMap = (await getSetting<Record<string, string>>(db, DIGEST_KEY)) ?? {};
  const due = ctx.members.filter((m) => {
    const p = m.prefs;
    if (p.digest === "off" || sentMap[m.email] === date) return false;
    if (p.digest === "weekdays" && (weekday === 0 || weekday === 6)) return false;
    if (minutes < p.digestHour * 60) return false;
    return !isAway(p, ctx.now) && !isQuiet(p, ctx.now);
  });
  if (!due.length) return 0;
  const t = await loadTodos(db, new Date(ctx.now.getTime() - 86_400_000).toISOString(), ctx.now.getTime());
  let sent = 0;
  for (const m of due) {
    sentMap[m.email] = date; // auch wenn nichts zu tun ist: heute erledigt
    const mine = await db
      .prepare(`SELECT COUNT(*) AS n FROM wa_threads WHERE assigned_to = ? AND status = 'open' AND unread > 0`)
      .bind(m.email)
      .first<{ n: number }>();
    const lines = digestLines(t, m, mine?.n ?? 0);
    if (!lines.length || !resolveRecipient(ctx, m.email)) continue;
    const n: Notice = {
      kind: "digest",
      subject: `Heute zu tun: ${lines.length} Punkt${lines.length === 1 ? "" : "e"}`,
      intro: `Guten Morgen${m.name ? `, ${m.name.split(/\s+/)[0]}` : ""}! Das steht heute im Marketing Cockpit an:`,
      quote: lines.map((l) => `• ${l}`).join("\n"),
      path: "#/",
      linkLabel: "Cockpit öffnen",
    };
    const { text, html } = renderNotice(ctx.env, n);
    try {
      const r = await new SendService(ctx.env, ctx.provider()).sendEmail({ to: m.email, subject: n.subject, text, html, kind: "transactional", contactId: null });
      if (r.status === "sent") sent++;
    } catch (e) {
      console.error("Tageszusammenfassung fehlgeschlagen:", e instanceof Error ? e.message : String(e));
    }
  }
  await setSetting(db, DIGEST_KEY, sentMap, iso);
  return sent;
}
