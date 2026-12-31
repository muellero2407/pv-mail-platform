import { Hono } from "hono";
import {
  APPT_KINDS,
  PLACEHOLDERS,
  apptText,
  apptValues,
  fillApptPlaceholders,
  normalizeAppointmentSettings,
  normalizeApptText,
  waWindowOpen,
  type AppointmentSettings,
  type ApptKind,
  type ApptText,
} from "@pv/shared";
import type { AppDeps, AppEnv } from "../types.js";
import type { Env } from "../env.js";
import { insertEventStmt } from "../lib/events.js";
import { escapeHtml as esc } from "../lib/encoding.js";
import { loadPersonalData, personalize } from "../lib/personalize.js";
import { SendService } from "../mail/send-service.js";
import { createMailProvider } from "../mail/factory.js";
import { photovateConfigured } from "../mastr/photovate-docs.js";
import { createPhotovateAdapter } from "../crm/photovate.js";
import { WhatsAppClient, loadWhatsAppSettings, whatsAppConfig } from "../whatsapp/client.js";
import { sendThreadText } from "../whatsapp/send.js";
import { findTemplate, listTemplates, sendTemplateToThread } from "../whatsapp/templates.js";
import { loadApptSyncState, loadAppointmentSettings, runAppointmentTick, saveAppointmentSettings } from "../appointments/sync.js";

/**
 * Terminbestätigungen – /api/admin/appointments
 *   GET  ?status=pending|sent|skipped|expired   Vorschläge mit Termin, Kontakt und vorgeschlagenem Kanal
 *   GET  /notices/:id                           fertige Nachricht (E-Mail und WhatsApp) zum Prüfen
 *   POST /notices/:id/send {channel, subject?, body?, confirm:true}   freigeben und senden
 *   POST /notices/:id/skip {note?}               nicht senden (Termin gilt als dem Kunden bekannt)
 *   POST /sync                                   jetzt mit Photovate abgleichen
 *   GET/PUT /settings                            Terminarten, Anlässe, Texte, WhatsApp-Vorlagen
 * Nichts wird automatisch gesendet. Terminnachrichten sind Servicemitteilungen (keine Werbung) → auch ohne
 * Newsletter-Einwilligung, Newsletter-Abmeldung sperrt sie nicht; Hardbounce/Beschwerde schon.
 */

interface NoticeRow {
  id: string;
  appointment_id: string;
  kind: ApptKind;
  contact_id: string | null;
  start_at: string;
  prev_start_at: string | null;
  status: string;
  channel: string | null;
  subject: string | null;
  body: string | null;
  note: string | null;
  error: string | null;
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
  type_id: string | null;
  type_name: string | null;
  end_at: string | null;
  appt_start_at: string;
  all_day: number;
  location: string | null;
  number: string | null;
  deleted_at: string | null;
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  email: string | null;
  contact_status: string | null;
}

const SELECT = `SELECT n.id, n.appointment_id, n.kind, n.contact_id, n.start_at, n.prev_start_at, n.status, n.channel, n.subject, n.body, n.note, n.error,
  n.decided_by, n.decided_at, n.created_at, a.type_id, a.type_name, a.end_at, a.start_at AS appt_start_at, a.all_day, a.location, a.number, a.deleted_at,
  c.first_name, c.last_name, c.company, c.email, c.status AS contact_status
  FROM appointment_notices n JOIN crm_appointments a ON a.id = n.appointment_id LEFT JOIN contacts c ON c.id = n.contact_id`;

const STATUSES = ["pending", "sent", "skipped", "expired"] as const;

function contactName(r: Pick<NoticeRow, "first_name" | "last_name" | "company">): string {
  return [r.first_name, r.last_name].filter(Boolean).join(" ").trim() || r.company || "(ohne Namen)";
}

async function senderName(db: D1Database, email: string): Promise<string> {
  const r = await db.prepare(`SELECT name FROM admin_users WHERE email = ?`).bind(email.toLowerCase()).first<{ name: string | null }>().catch(() => null);
  return r?.name?.trim() || "Ihr Team von Müller systems";
}

/** Ende eines verschobenen Termins: Dauer bleibt, wenn der Vorschlag für eine andere Zeit gilt. */
function endFor(r: NoticeRow): string | null {
  if (!r.end_at) return null;
  if (r.start_at === r.appt_start_at) return r.end_at;
  return new Date(Date.parse(r.start_at) + (Date.parse(r.end_at) - Date.parse(r.appt_start_at))).toISOString();
}

function valuesFor(r: NoticeRow, sender: string): Record<string, string> {
  return apptValues(
    { typeName: r.type_name ?? "Termin", startAt: r.start_at, endAt: endFor(r), allDay: r.all_day === 1, location: r.location, prevStartAt: r.prev_start_at, number: r.number },
    sender,
  );
}

/** Kontakt-Platzhalter ohne Ersatztext bekommen den Standard-Ersatz (sonst stünde bei fehlender Anrede nur „,“). */
function withDefaults(s: string): string {
  return s.replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, (all, k: string) => {
    const fb = PLACEHOLDERS.find((p) => p.key === k)?.fallback;
    return fb ? `{{${k}|${fb}}}` : all;
  });
}

export async function renderApptMail(
  env: Env,
  text: ApptText,
  r: NoticeRow,
  sender: string,
): Promise<{ subject: string; html: string; text: string }> {
  const data = await loadPersonalData(env.DB, r.contact_id, r.email);
  const values = valuesFor(r, sender);
  const subject = personalize(fillApptPlaceholders(withDefaults(text.subject), values), data, "text").replace(/\s+/g, " ").trim();
  const body = withDefaults(text.body);
  const plain = personalize(fillApptPlaceholders(body, values), data, "text");
  const html = personalize(fillApptPlaceholders(esc(body), values, esc), data, "html");
  const company = env.MAIL_FROM_NAME || "Müller systems GmbH";
  const privacy = env.PRIVACY_POLICY_URL?.trim();
  const paragraphs = html
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 14px">${p.replace(/\n/g, "<br>")}</p>`)
    .join("\n");
  const footer = `${esc(company)} · Hoher Markstein 8 · 97631 Bad Königshofen · www.mueller-systems.eu`;
  return {
    subject,
    html: `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#f4f4f4;font-family:Arial,Helvetica,sans-serif;color:#333333;font-size:15px;line-height:1.5">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 10px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff"><tr><td style="padding:28px 28px 18px">
${paragraphs}
</td></tr><tr><td style="padding:14px 28px 22px;border-top:1px solid #eeeeee;font-size:12px;color:#888888">
${footer}${privacy ? ` · <a href="${esc(privacy)}" style="color:#888888">Datenschutz</a>` : ""}
</td></tr></table></td></tr></table></body></html>`,
    text: `${plain}\n\n--\n${company} · Hoher Markstein 8 · 97631 Bad Königshofen · www.mueller-systems.eu${privacy ? `\nDatenschutz: ${privacy}` : ""}`,
  };
}

interface WaOption {
  available: boolean;
  mode: "free" | "template" | null;
  threadId: string | null;
  templateName: string | null;
  reason: string | null;
}

/** Kann per WhatsApp gesendet werden? Nur mit Einwilligung; im 24-Stunden-Fenster frei, sonst mit freigegebener Vorlage. */
async function waOption(env: Env, s: AppointmentSettings, contactId: string | null, kind: ApptKind, now: number): Promise<WaOption> {
  const none = (reason: string, threadId: string | null = null): WaOption => ({ available: false, mode: null, threadId, templateName: null, reason });
  if (!contactId) return none("Kein Kontakt");
  if (!whatsAppConfig(env)) return none("WhatsApp ist nicht eingerichtet");
  const t = await env.DB.prepare(
    `SELECT id, wa_phone, last_inbound_at FROM wa_threads WHERE contact_id = ? AND consent_status = 'granted' ORDER BY updated_at DESC LIMIT 1`,
  )
    .bind(contactId)
    .first<{ id: string; wa_phone: string | null; last_inbound_at: string | null }>();
  if (!t || !t.wa_phone) return none("Keine WhatsApp-Einwilligung");
  if (await env.DB.prepare(`SELECT 1 AS x FROM suppressions WHERE channel = 'whatsapp' AND address = ?`).bind(t.wa_phone).first()) {
    return none("WhatsApp-Nummer gesperrt", t.id);
  }
  if (waWindowOpen(t.last_inbound_at, now)) return { available: true, mode: "free", threadId: t.id, templateName: null, reason: null };
  const name = s.waTemplates[kind];
  if (!name) return none("Kunde hat in den letzten 24 Stunden nicht geschrieben – dafür ist eine WhatsApp-Vorlage nötig (Einstellungen)", t.id);
  const tpl = await findTemplate(env.DB, { name });
  if (!tpl || tpl.status !== "APPROVED" || !tpl.sendable) return none(`WhatsApp-Vorlage „${name}“ ist (noch) nicht freigegeben`, t.id);
  return { available: true, mode: "template", threadId: t.id, templateName: name, reason: null };
}

function emailOption(r: Pick<NoticeRow, "email" | "contact_status">): { available: boolean; reason: string | null } {
  if (!r.email) return { available: false, reason: "Keine E-Mail-Adresse" };
  if (r.contact_status === "bounced" || r.contact_status === "complained") return { available: false, reason: "E-Mail-Adresse gesperrt (unzustellbar/Beschwerde)" };
  return { available: true, reason: null };
}

export function appointmentRoutes(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const waClient = async (env: Env) => {
    const cfg = whatsAppConfig(env);
    return cfg ? new WhatsAppClient({ ...cfg, messagingAccountId: (await loadWhatsAppSettings(env.DB)).messagingAccountId }, deps.whatsappFetch) : null;
  };
  const load = (db: D1Database, id: string) => db.prepare(`${SELECT} WHERE n.id = ?`).bind(id).first<NoticeRow>();

  app.get("/", async (c) => {
    const db = c.env.DB;
    const q = c.req.query("status");
    const status = (STATUSES as readonly string[]).includes(q ?? "") ? q! : "pending";
    const since30 = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const [rows, counts, s, state] = await Promise.all([
      db
        .prepare(
          `${SELECT} WHERE n.status = ?${status === "pending" ? "" : " AND n.updated_at >= ?"} ORDER BY ${status === "pending" ? "n.start_at ASC" : "n.updated_at DESC"} LIMIT 300`,
        )
        .bind(...(status === "pending" ? [status] : [status, since30]))
        .all<NoticeRow>(),
      db
        .prepare(`SELECT status, count(*) AS n FROM appointment_notices WHERE status = 'pending' OR updated_at >= ? GROUP BY status`)
        .bind(since30)
        .all<{ status: string; n: number }>(),
      loadAppointmentSettings(db),
      loadApptSyncState(db),
    ]);
    const ids = [...new Set(rows.results.map((r) => r.contact_id).filter((x): x is string => !!x))];
    const granted = new Set<string>();
    for (let i = 0; i < ids.length; i += 80) {
      const part = ids.slice(i, i + 80);
      const r = await db
        .prepare(`SELECT DISTINCT contact_id FROM wa_threads WHERE consent_status = 'granted' AND contact_id IN (${part.map(() => "?").join(",")})`)
        .bind(...part)
        .all<{ contact_id: string }>();
      for (const x of r.results) granted.add(x.contact_id);
    }
    return c.json({
      enabled: s.enabled,
      configured: !!deps.crmFetch || photovateConfigured(c.env),
      lastRunAt: state.lastRunAt,
      lastError: state.lastError,
      counts: Object.fromEntries(counts.results.map((x) => [x.status, x.n])),
      items: rows.results.map((r) => ({
        id: r.id,
        kind: r.kind,
        status: r.status,
        startAt: r.start_at,
        prevStartAt: r.prev_start_at,
        allDay: r.all_day === 1,
        typeName: r.type_name,
        number: r.number,
        location: r.location,
        deleted: !!r.deleted_at,
        contact: r.contact_id ? { id: r.contact_id, name: contactName(r) } : null,
        suggested: r.contact_id && granted.has(r.contact_id) ? "whatsapp" : r.email ? "email" : null,
        channel: r.channel,
        note: r.note,
        error: r.error,
        decidedBy: r.decided_by,
        decidedAt: r.decided_at,
        createdAt: r.created_at,
      })),
    });
  });

  app.get("/notices/:id", async (c) => {
    const db = c.env.DB;
    const r = await load(db, c.req.param("id"));
    if (!r) return c.json({ error: "not_found" }, 404);
    const s = await loadAppointmentSettings(db);
    const sender = await senderName(db, r.decided_by ?? c.get("user").email);
    const text: ApptText = r.subject && r.body ? { subject: r.subject, body: r.body } : apptText(s, r.type_id ?? "", r.type_name ?? "", r.kind);
    const mail = await renderApptMail(c.env, text, r, sender);
    const wa = await waOption(c.env, s, r.contact_id, r.kind, Date.now());
    let waText: string | null = null;
    if (wa.mode === "free") waText = mail.text.split("\n\n--\n")[0] ?? mail.text;
    if (wa.mode === "template" && wa.templateName) {
      const tpl = await findTemplate(db, { name: wa.templateName });
      if (tpl) {
        const person = await loadPersonalData(db, r.contact_id, r.email);
        const vals = valuesFor(r, sender);
        waText = tpl.body.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/g, (all, k: string) => vals[k] || personalize(`{{${k}}}`, person, "text") || tpl.fallbacks[k] || all);
        if (tpl.footer) waText += `\n\n${tpl.footer}`;
      }
    }
    const email = emailOption(r);
    return c.json({
      id: r.id,
      kind: r.kind,
      status: r.status,
      startAt: r.start_at,
      endAt: endFor(r),
      prevStartAt: r.prev_start_at,
      allDay: r.all_day === 1,
      typeName: r.type_name,
      number: r.number,
      location: r.location,
      deleted: !!r.deleted_at,
      contact: r.contact_id ? { id: r.contact_id, name: contactName(r), email: r.email } : null,
      channel: r.channel,
      note: r.note,
      error: r.error,
      decidedBy: r.decided_by,
      decidedAt: r.decided_at,
      text,
      mail: { subject: mail.subject, html: mail.html, text: mail.text },
      channels: {
        email: { ...email, address: r.email },
        whatsapp: { available: wa.available, mode: wa.mode, reason: wa.reason, templateName: wa.templateName, text: waText },
      },
      suggested: wa.available ? "whatsapp" : email.available ? "email" : null,
    });
  });

  app.post("/notices/:id/preview", async (c) => {
    const db = c.env.DB;
    const r = await load(db, c.req.param("id"));
    if (!r) return c.json({ error: "not_found" }, 404);
    const text = normalizeApptText(await c.req.json().catch(() => ({})));
    if ("error" in text) return c.json({ error: text.error }, 400);
    const mail = await renderApptMail(c.env, text, r, await senderName(db, c.get("user").email));
    return c.json({ subject: mail.subject, html: mail.html, text: mail.text });
  });

  app.post("/notices/:id/send", async (c) => {
    const db = c.env.DB;
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    if (body.confirm !== true) return c.json({ error: "confirm_required" }, 400);
    const r = await load(db, c.req.param("id"));
    if (!r) return c.json({ error: "not_found" }, 404);
    if (r.status !== "pending") return c.json({ error: "not_pending" }, 409);
    const nowIso = new Date().toISOString();
    if (r.start_at < nowIso) return c.json({ error: "in_past" }, 409);
    if (!r.contact_id) return c.json({ error: "no_contact" }, 409);
    const user = c.get("user").email;
    const s = await loadAppointmentSettings(db);
    const sender = await senderName(db, user);
    let text = apptText(s, r.type_id ?? "", r.type_name ?? "", r.kind);
    if (body.subject !== undefined || body.body !== undefined) {
      const t = normalizeApptText({ subject: body.subject ?? text.subject, body: body.body ?? text.body });
      if ("error" in t) return c.json({ error: t.error }, 400);
      text = t;
    }
    const channel = body.channel === "whatsapp" ? "whatsapp" : body.channel === "email" ? "email" : null;
    if (!channel) return c.json({ error: "channel_required" }, 400);

    let messageId: string;
    let sentText = text;
    const mail = await renderApptMail(c.env, text, r, sender);
    if (channel === "email") {
      const opt = emailOption(r);
      if (!opt.available) return c.json({ error: "email_unavailable", message: opt.reason }, 409);
      const service = new SendService(c.env, (deps.mailProvider ?? createMailProvider)(c.env));
      const out = await service.sendEmail({
        to: r.email!,
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        kind: "transactional",
        contactId: r.contact_id,
        allowSuppressionReasons: ["unsubscribe"],
      });
      if (out.status !== "sent") {
        const msg = out.status === "failed" ? out.error.slice(0, 300) : out.status === "suppressed" ? "Adresse auf der Sperrliste" : out.status;
        await db.prepare(`UPDATE appointment_notices SET error = ?, updated_at = ? WHERE id = ?`).bind(msg, nowIso, r.id).run();
        return c.json({ error: "send_failed", message: msg }, out.status === "suppressed" ? 409 : 502);
      }
      messageId = out.messageId;
      sentText = { subject: mail.subject, body: mail.text.split("\n\n--\n")[0] ?? mail.text };
    } else {
      const wa = await waOption(c.env, s, r.contact_id, r.kind, Date.now());
      if (!wa.available || !wa.threadId) return c.json({ error: "whatsapp_unavailable", message: wa.reason }, 409);
      const client = await waClient(c.env);
      if (!client) return c.json({ error: "whatsapp_unavailable", message: "WhatsApp ist nicht eingerichtet" }, 409);
      if (wa.mode === "free") {
        const plain = mail.text.split("\n\n--\n")[0] ?? mail.text;
        const out = await sendThreadText(db, client, wa.threadId, plain, user, "reply", nowIso);
        if (!out.ok) {
          const msg = out.error === "whatsapp_error" ? out.message : out.error;
          await db.prepare(`UPDATE appointment_notices SET error = ?, updated_at = ? WHERE id = ?`).bind(msg.slice(0, 300), nowIso, r.id).run();
          return c.json({ error: "send_failed", message: msg }, 502);
        }
        messageId = out.id;
        sentText = { subject: "", body: plain };
      } else {
        const tpl = await findTemplate(db, { name: wa.templateName! });
        if (!tpl) return c.json({ error: "whatsapp_unavailable", message: "Vorlage fehlt" }, 409);
        const out = await sendTemplateToThread(db, client, {
          threadId: wa.threadId,
          template: tpl,
          values: valuesFor(r, sender),
          by: user,
          kind: "manual",
          requireConsent: true,
          now: nowIso,
        });
        if (!out.ok) {
          const msg = out.error === "whatsapp_error" ? out.message : out.error === "missing_values" ? `Wert fehlt: ${(out.missing ?? []).join(", ")}` : out.error;
          await db.prepare(`UPDATE appointment_notices SET error = ?, updated_at = ? WHERE id = ?`).bind(msg.slice(0, 300), nowIso, r.id).run();
          return c.json({ error: "send_failed", message: msg }, out.error === "whatsapp_error" ? 502 : 409);
        }
        messageId = out.id;
        sentText = { subject: "", body: out.text };
      }
    }
    await db.batch([
      db
        .prepare(
          `UPDATE appointment_notices SET status = 'sent', channel = ?, subject = ?, body = ?, message_id = ?, error = NULL, decided_by = ?, decided_at = ?, updated_at = ? WHERE id = ?`,
        )
        .bind(channel, sentText.subject || null, sentText.body, messageId, user, nowIso, nowIso, r.id),
      confirmStmt(db, r, nowIso),
      insertEventStmt(db, { type: "appointment.notice_sent", channel, contactId: r.contact_id, data: { noticeId: r.id, kind: r.kind, by: user } }),
    ]);
    return c.json({ ok: true, channel });
  });

  app.post("/notices/:id/skip", async (c) => {
    const db = c.env.DB;
    const body = (await c.req.json().catch(() => ({}))) as { note?: unknown };
    const r = await load(db, c.req.param("id"));
    if (!r) return c.json({ error: "not_found" }, 404);
    if (r.status !== "pending") return c.json({ error: "not_pending" }, 409);
    const nowIso = new Date().toISOString();
    const note = typeof body.note === "string" ? body.note.trim().slice(0, 300) : "";
    await db.batch([
      db
        .prepare(`UPDATE appointment_notices SET status = 'skipped', note = ?, decided_by = ?, decided_at = ?, updated_at = ? WHERE id = ?`)
        .bind(note || null, c.get("user").email, nowIso, nowIso, r.id),
      // „Nicht senden“ heißt meist: Kunde weiß es schon (z. B. telefonisch) → spätere Verschiebung wird wieder vorgeschlagen
      confirmStmt(db, r, nowIso),
    ]);
    return c.json({ ok: true });
  });

  app.post("/sync", async (c) => {
    const r = await runAppointmentTick(c.env, { force: true, ...(deps.crmFetch ? { fetch: deps.crmFetch as typeof fetch } : {}) });
    return c.json(r);
  });

  app.get("/settings", async (c) => {
    const db = c.env.DB;
    const [s, state, templates] = await Promise.all([loadAppointmentSettings(db), loadApptSyncState(db), listTemplates(db)]);
    const configured = !!deps.crmFetch || photovateConfigured(c.env);
    let types = state.types;
    let typesError: string | null = null;
    // Vor dem ersten Abgleich (ausgeschaltet) die Terminarten direkt aus Photovate lesen
    if (!types.length && configured) {
      try {
        types = await createPhotovateAdapter(c.env, deps.crmFetch as typeof fetch | undefined).listAppointmentTypes();
      } catch (e) {
        typesError = e instanceof Error ? e.message.slice(0, 200) : String(e);
      }
    }
    return c.json({
      typesError,
      settings: s,
      configured,
      whatsappConfigured: !!whatsAppConfig(c.env),
      types: types.filter((t) => !t.deleted || s.typeIds.includes(t.id)),
      lastRunAt: state.lastRunAt,
      lastError: state.lastError,
      waTemplates: templates.map((t) => ({ name: t.name, status: t.status, sendable: t.sendable, variables: t.variables, body: t.body })),
      kinds: APPT_KINDS,
    });
  });

  app.put("/settings", async (c) => {
    const s = normalizeAppointmentSettings(await c.req.json().catch(() => ({})));
    await saveAppointmentSettings(c.env.DB, s, new Date().toISOString());
    return c.json({ ok: true, settings: s });
  });

  return app;
}

/** Was der Kunde jetzt weiß: Bestätigung/Verschiebung/Erinnerung → diese Zeit; Absage → nichts mehr. */
function confirmStmt(db: D1Database, r: NoticeRow, nowIso: string): D1PreparedStatement {
  return r.kind === "cancel"
    ? db.prepare(`UPDATE crm_appointments SET confirmed_start_at = NULL, updated_at = ? WHERE id = ?`).bind(nowIso, r.appointment_id)
    : db.prepare(`UPDATE crm_appointments SET confirmed_start_at = ?, updated_at = ? WHERE id = ?`).bind(r.start_at, nowIso, r.appointment_id);
}
