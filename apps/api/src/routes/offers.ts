import { Hono } from "hono";
import {
  PLACEHOLDERS,
  DEFAULT_OFFER_MAIL,
  OFFER_MAIL_GAP_DAYS,
  OFFER_WA_BUTTON,
  OFFER_WA_HINT,
  fillOfferPlaceholders,
  normalizeOfferMail,
  waChatLink,
  type OfferMailText,
} from "@pv/shared";
import type { AppDeps, AppEnv } from "../types.js";
import type { Env } from "../env.js";
import { insertEventStmt } from "../lib/events.js";
import { newId } from "../lib/ids.js";
import { escapeHtml as esc } from "../lib/encoding.js";
import { loadPersonalData, personalize } from "../lib/personalize.js";
import { loadAttributionSettings } from "../tracking/attribution.js";
import { loadWaConsentSettings } from "../whatsapp/consent.js";
import { enqueueCrmWrite, dueDateAfterBusinessDays } from "../crm/writes.js";
import { SendService } from "../mail/send-service.js";
import { createMailProvider } from "../mail/factory.js";

/**
 * Offene Angebote – /api/admin/offers
 *   GET   ?days=N | ?from=JJJJ-MM-TT&to=JJJJ-MM-TT, &basis=status|created
 *         Projekte mit offenem Status (ohne Auftrags-/Verloren-Status) samt Kontakt, WhatsApp-Stand und letztem Schritt
 *   POST  /mail     {dealIds, subject, body, confirm:true, test?} Nachfass-Mail mit WhatsApp-Link (transaktional, je Kontakt höchstens alle 14 Tage)
 *   POST  /tasks    {dealIds, title, description?, assignedTo?, dueDays?, confirm:true} Photovate-Aufgabe je Projekt (Warteschlange)
 *   POST  /mail/preview {dealId, subject, body} ausgefüllte Mail zum Ansehen (nichts gesendet, nichts gespeichert)
 *   POST  /actions  {dealIds, kind: record|template} nur Protokoll („Zuletzt“), wenn die Oberfläche etwas über andere Wege erledigt hat
 *
 * Die Mail geht auch an Kontakte ohne Newsletter-Einwilligung → nur Angebotsbezug, nie Werbung für anderes.
 */

const MAIL_KEY = "offer_followup";
const CLOSED_NAME = /^(won|lost|verloren|gewonnen|storniert|abgesagt)$/i;
const MAX_ROWS = 1000;
const MAIL_BATCH = 20;
const TASK_BATCH = 100;

export type OfferWaState = "none" | "requested" | "granted" | "declined";

interface Row {
  id: string;
  photovate_id: string;
  deal_number: string | null;
  status_id: string | null;
  status_changed_at: string | null;
  crm_created_at: string | null;
  amount: number | null;
  project_type_id: string | null;
  contact_id: string;
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  email: string | null;
  phone: string | null;
  phone_type: string | null;
  contact_status: string;
  wa_contact: string | null;
  wa_phone: string | null;
  wa_suppressed: number | null;
  last_action: string | null;
  last_mail: string | null;
}

const SELECT = `SELECT d.id, d.photovate_id, d.deal_number, d.status_id, d.status_changed_at, d.crm_created_at, d.amount, d.project_type_id,
    c.id AS contact_id, c.first_name, c.last_name, c.company, c.email, c.phone, c.phone_type, c.status AS contact_status,
    (SELECT t.consent_status FROM wa_threads t WHERE t.contact_id = c.id AND t.consent_status IS NOT NULL ORDER BY t.consent_at DESC LIMIT 1) AS wa_contact,
    (SELECT t.consent_status FROM wa_threads t WHERE c.phone IS NOT NULL AND t.wa_phone = c.phone AND t.consent_status IS NOT NULL ORDER BY t.consent_at DESC LIMIT 1) AS wa_phone,
    (SELECT 1 FROM suppressions s WHERE s.channel = 'whatsapp' AND s.address = c.phone) AS wa_suppressed,
    (SELECT a.kind || '|' || a.created_at || '|' || a.created_by FROM offer_actions a WHERE a.deal_id = d.id ORDER BY a.created_at DESC LIMIT 1) AS last_action,
    (SELECT max(a.created_at) FROM offer_actions a WHERE a.contact_id = c.id AND a.kind = 'mail') AS last_mail
  FROM crm_deals d JOIN contacts c ON c.id = d.contact_id`;

export function offerWaState(r: Pick<Row, "wa_contact" | "wa_phone" | "wa_suppressed" | "last_mail">): OfferWaState {
  const s = r.wa_contact ?? r.wa_phone;
  if (s === "granted") return "granted";
  if (s === "declined" || s === "revoked" || r.wa_suppressed) return "declined";
  if (s === "requested" || r.last_mail) return "requested";
  return "none";
}

export async function openStatuses(db: D1Database): Promise<{ id: string; name: string }[] & { asOrder?: string[] }> {
  const [all, attribution] = await Promise.all([
    db.prepare(`SELECT external_id AS id, name FROM crm_lookups WHERE system = 'photovate' AND kind = 'deal_status' ORDER BY name`).all<{ id: string; name: string }>(),
    loadAttributionSettings(db),
  ]);
  const orders = new Set(attribution.orderStatusIds);
  const open = all.results.filter((s) => !CLOSED_NAME.test(s.name.trim()));
  const out: { id: string; name: string }[] & { asOrder?: string[] } = open.filter((s) => !orders.has(s.id));
  // Namen offener Status, die unter Einstellungen → Auswertung als „Auftrag“ markiert sind (Hinweis in der Oberfläche)
  out.asOrder = open.filter((s) => orders.has(s.id)).map((s) => s.name);
  return out;
}

async function loadMailText(db: D1Database): Promise<OfferMailText> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(MAIL_KEY).first<{ value: string }>();
  try {
    const v = normalizeOfferMail(row ? JSON.parse(row.value) : null);
    return "error" in v ? DEFAULT_OFFER_MAIL : v;
  } catch {
    return DEFAULT_OFFER_MAIL;
  }
}

async function senderName(db: D1Database, email: string): Promise<string> {
  const r = await db.prepare(`SELECT name FROM admin_users WHERE email = ?`).bind(email.toLowerCase()).first<{ name: string | null }>().catch(() => null);
  return r?.name?.trim() || "Ihr Team von Müller systems";
}

function dateOnly(s: string | null): string | null {
  return s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}

/** HTML und Text der Nachfass-Mail für einen Kontakt. */
export async function renderOfferMail(
  env: Env,
  text: OfferMailText,
  r: Pick<Row, "contact_id" | "email" | "deal_number" | "project_type_id">,
  projectTypeName: string | null,
  sender: string,
  link: string,
): Promise<{ subject: string; html: string; text: string }> {
  const data = await loadPersonalData(env.DB, r.contact_id, r.email);
  // Kontakt-Platzhalter ohne eigenen Ersatztext bekommen den Standard-Ersatz (z. B. „Sehr geehrte Damen und Herren“) – sonst stünde oben nur ein Komma
  const withDefaults = (s: string) =>
    s.replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, (all, k: string) => {
      const fb = PLACEHOLDERS.find((p) => p.key === k)?.fallback;
      return fb ? `{{${k}|${fb}}}` : all;
    });
  text = { ...text, subject: withDefaults(text.subject), body: withDefaults(text.body) };
  const values = { projekt_nr: r.deal_number, projektart: projectTypeName, absender: sender };
  const subject = personalize(fillOfferPlaceholders(text.subject, values), data, "text").replace(/\s+/g, " ").replace(/\s+–\s+–/, " –").trim();
  const bodyText = personalize(fillOfferPlaceholders(text.body, values), data, "text");
  const bodyHtml = personalize(fillOfferPlaceholders(esc(text.body), values, esc), data, "html");
  const company = env.MAIL_FROM_NAME || "Müller systems GmbH";
  const privacy = env.PRIVACY_POLICY_URL?.trim();
  const button = `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:6px 0 8px"><tr><td style="background:#1f9d55;border-radius:24px">
<a href="${esc(link)}" style="display:inline-block;padding:12px 22px;color:#ffffff;text-decoration:none;font-weight:bold;font-size:15px">Per WhatsApp schreiben</a></td></tr></table>
<p style="margin:0 0 14px;font-size:12px;color:#666666">${esc(OFFER_WA_HINT)}</p>`;
  const paragraphs = bodyHtml
    .split(/\n{2,}/)
    .map((p) => (p.trim() === esc(OFFER_WA_BUTTON) || p.trim() === OFFER_WA_BUTTON ? button : `<p style="margin:0 0 14px">${p.replace(/\n/g, "<br>")}</p>`))
    .join("\n");
  const html = `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#f4f4f4;font-family:Arial,Helvetica,sans-serif;color:#333333;font-size:15px;line-height:1.5">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 10px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff"><tr><td style="padding:28px 28px 18px">
${paragraphs}
</td></tr><tr><td style="padding:14px 28px 22px;border-top:1px solid #eeeeee;font-size:12px;color:#888888">
${esc(company)} · Hoher Markstein 8 · 97631 Bad Königshofen · www.mueller-systems.eu${privacy ? ` · <a href="${esc(privacy)}" style="color:#888888">Datenschutz</a>` : ""}
</td></tr></table></td></tr></table></body></html>`;
  const plain = bodyText.replace(OFFER_WA_BUTTON, `Per WhatsApp schreiben: ${link}\n${OFFER_WA_HINT}`);
  return {
    subject,
    html,
    text: `${plain}\n\n--\n${company} · Hoher Markstein 8 · 97631 Bad Königshofen · www.mueller-systems.eu${privacy ? `\nDatenschutz: ${privacy}` : ""}`,
  };
}

function idList(v: unknown, max: number): string[] {
  return Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && /^[0-9A-Za-z]{10,40}$/.test(x)))].slice(0, max) : [];
}

async function loadRows(db: D1Database, ids: string[]): Promise<Row[]> {
  if (!ids.length) return [];
  const r = await db.prepare(`${SELECT} WHERE d.id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all<Row>();
  return r.results;
}

export function offerRoutes(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  app.get("/", async (c) => {
    const db = c.env.DB;
    const statuses = await openStatuses(db);
    const basis = c.req.query("basis") === "created" ? "created" : "status";
    const days = Number(c.req.query("days"));
    const from = /^\d{4}-\d{2}-\d{2}$/.test(c.req.query("from") ?? "") ? c.req.query("from")! : null;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(c.req.query("to") ?? "") ? c.req.query("to")! : null;
    const since = Number.isFinite(days) && days > 0 ? new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10) : from;

    const [rows, types, mail, consent, sender] = await Promise.all([
      statuses.length
        ? db
            .prepare(
              `${SELECT} WHERE d.status_id IN (${statuses.map(() => "?").join(",")}) AND d.crm_deleted_at IS NULL AND d.archived = 0 AND c.crm_deleted_at IS NULL
               ORDER BY coalesce(d.status_changed_at, d.crm_created_at) DESC LIMIT ${MAX_ROWS}`,
            )
            .bind(...statuses.map((s) => s.id))
            .all<Row>()
        : Promise.resolve({ results: [] as Row[] }),
      db.prepare(`SELECT external_id AS id, name FROM crm_lookups WHERE system = 'photovate' AND kind = 'project_type'`).all<{ id: string; name: string }>(),
      loadMailText(db),
      loadWaConsentSettings(db),
      senderName(db, c.get("user").email),
    ]);
    const typeName = new Map(types.results.map((t) => [t.id, t.name]));
    const now = Date.now();
    const offers = rows.results
      .map((r) => {
        const approx = basis === "status" && !r.status_changed_at;
        const sinceAt = basis === "created" ? r.crm_created_at : (r.status_changed_at ?? r.crm_created_at);
        const [kind, at, by] = (r.last_action ?? "").split("|");
        return {
          dealId: r.id,
          dealNumber: r.deal_number,
          statusId: r.status_id,
          projectType: r.project_type_id ? (typeName.get(r.project_type_id) ?? null) : null,
          amount: r.amount,
          since: sinceAt,
          sinceApprox: approx,
          days: sinceAt ? Math.max(0, Math.floor((now - Date.parse(sinceAt)) / 86_400_000)) : null,
          contact: {
            id: r.contact_id,
            name: [r.first_name, r.last_name].filter(Boolean).join(" ") || r.company || r.email || "(ohne Namen)",
            company: r.first_name || r.last_name ? r.company : null,
            email: r.email,
            phone: r.phone,
            phoneType: r.phone ? r.phone_type : null,
            status: r.contact_status,
          },
          wa: offerWaState(r),
          lastAction: kind ? { kind, at, by } : null,
          lastMailAt: r.last_mail,
        };
      })
      .filter((o) => {
        const d = dateOnly(o.since);
        if (since && (!d || d < since)) return false;
        if (to && (!d || d > to)) return false;
        return true;
      });
    return c.json({
      statuses: statuses.map((s) => ({ ...s, count: offers.filter((o) => o.statusId === s.id).length })),
      defaultStatusIds: (() => {
        const hit = statuses.filter((s) => /angebot\s+(verschickt|versendet|gesendet)/i.test(s.name));
        return (hit.length ? hit : statuses.slice(0, 1)).map((s) => s.id);
      })(),
      offers,
      truncated: rows.results.length >= MAX_ROWS,
      syncSince: "2026-12-09",
      statusesAsOrder: statuses.asOrder ?? [],
      mail: { ...mail, defaults: DEFAULT_OFFER_MAIL, sender, link: waChatLink(consent.businessPhone, consent.linkText), linkText: consent.linkText, gapDays: OFFER_MAIL_GAP_DAYS },
    });
  });

  // Vorschau: Mail mit den Angaben eines ausgewählten Angebots ausfüllen – sendet und speichert nichts
  app.post("/mail/preview", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const text = normalizeOfferMail(body);
    if ("error" in text) return c.json({ error: text.error }, 400);
    const id = typeof body.dealId === "string" ? body.dealId : "";
    const db = c.env.DB;
    const [rows, consent, sender, types] = await Promise.all([
      loadRows(db, id ? [id] : []),
      loadWaConsentSettings(db),
      senderName(db, c.get("user").email),
      db.prepare(`SELECT external_id AS id, name FROM crm_lookups WHERE system = 'photovate' AND kind = 'project_type'`).all<{ id: string; name: string }>(),
    ]);
    const r = rows[0];
    if (!r) return c.json({ error: "not_found" }, 404);
    const typeName = r.project_type_id ? (types.results.find((t) => t.id === r.project_type_id)?.name ?? null) : null;
    const m = await renderOfferMail(c.env, text, r, typeName, sender, waChatLink(consent.businessPhone, consent.linkText));
    return c.json({ subject: m.subject, html: m.html, to: r.email });
  });

  app.post("/mail", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    if (body.confirm !== true) return c.json({ error: "confirm_required" }, 400);
    const text = normalizeOfferMail(body);
    if ("error" in text) return c.json({ error: text.error }, 400);
    const ids = idList(body.dealIds, MAIL_BATCH);
    if (!ids.length) return c.json({ error: "no_selection" }, 400);
    const db = c.env.DB;
    const user = c.get("user").email;
    const nowIso = new Date().toISOString();
    await db
      .prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
      .bind(MAIL_KEY, JSON.stringify(text), nowIso)
      .run();
    const [rows, consent, sender, types] = await Promise.all([
      loadRows(db, ids),
      loadWaConsentSettings(db),
      senderName(db, user),
      db.prepare(`SELECT external_id AS id, name FROM crm_lookups WHERE system = 'photovate' AND kind = 'project_type'`).all<{ id: string; name: string }>(),
    ]);
    const typeName = new Map(types.results.map((t) => [t.id, t.name]));
    const link = waChatLink(consent.businessPhone, consent.linkText);
    const service = new SendService(c.env, (deps.mailProvider ?? createMailProvider)(c.env));

    if (body.test === true) {
      const r = rows[0];
      if (!r) return c.json({ error: "not_found" }, 404);
      const m = await renderOfferMail(c.env, text, r, r.project_type_id ? (typeName.get(r.project_type_id) ?? null) : null, sender, link);
      const out = await service.sendEmail({ to: user, subject: `[Test] ${m.subject}`, html: m.html, text: m.text, kind: "test", contactId: null });
      return out.status === "sent" ? c.json({ ok: true, to: user }) : c.json({ error: "send_failed", detail: out.status }, 502);
    }

    const gapFrom = new Date(Date.now() - OFFER_MAIL_GAP_DAYS * 86_400_000).toISOString();
    const seen = new Set<string>();
    const result = { sent: 0, skipped: [] as { dealId: string; reason: string }[], failed: [] as { dealId: string; reason: string }[] };
    for (const id of ids) {
      const r = rows.find((x) => x.id === id);
      const skip = (reason: string) => result.skipped.push({ dealId: id, reason });
      if (!r) {
        skip("not_found");
        continue;
      }
      const wa = offerWaState({ ...r, last_mail: null });
      if (seen.has(r.contact_id)) skip("same_contact");
      else if (!r.email) skip("no_email");
      else if (["unsubscribed", "bounced", "complained"].includes(r.contact_status)) skip("email_blocked");
      else if (wa === "granted") skip("wa_granted");
      else if (wa === "declined") skip("wa_declined");
      else if (r.last_mail && r.last_mail > gapFrom) skip("recent_mail");
      else {
        seen.add(r.contact_id);
        try {
          const m = await renderOfferMail(c.env, text, r, r.project_type_id ? (typeName.get(r.project_type_id) ?? null) : null, sender, link);
          const out = await service.sendEmail({ to: r.email, subject: m.subject, html: m.html, text: m.text, kind: "transactional", contactId: r.contact_id });
          if (out.status === "sent") {
            result.sent++;
            await db.batch([
              db
                .prepare(`INSERT INTO offer_actions (id, deal_id, contact_id, kind, detail, created_by, created_at) VALUES (?, ?, ?, 'mail', ?, ?, ?)`)
                .bind(newId(), r.id, r.contact_id, out.messageId, user, new Date().toISOString()),
              insertEventStmt(db, { type: "offer.followup_sent", contactId: r.contact_id, messageId: out.messageId, data: { dealId: r.id, by: user } }),
            ]);
          } else if (out.status === "suppressed") skip("suppressed");
          else result.failed.push({ dealId: id, reason: out.status === "failed" ? out.error.slice(0, 200) : out.status });
        } catch (e) {
          result.failed.push({ dealId: id, reason: e instanceof Error ? e.message.slice(0, 200) : "Fehler" });
        }
      }
    }
    return c.json(result);
  });

  app.post("/tasks", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    if (body.confirm !== true) return c.json({ error: "confirm_required" }, 400);
    const title = typeof body.title === "string" ? body.title.replace(/\s+/g, " ").trim().slice(0, 200) : "";
    if (!title) return c.json({ error: "title_required" }, 400);
    const ids = idList(body.dealIds, TASK_BATCH);
    if (!ids.length) return c.json({ error: "no_selection" }, 400);
    const db = c.env.DB;
    const user = c.get("user").email;
    const dueDays = Math.min(30, Math.max(0, Number.isFinite(Number(body.dueDays)) ? Math.round(Number(body.dueDays)) : 1));
    const assignedTo = typeof body.assignedTo === "string" && /^[0-9a-f-]{36}$/i.test(body.assignedTo) ? body.assignedTo : null;
    const extra = typeof body.description === "string" ? body.description.trim().slice(0, 2000) : "";
    const rows = await loadRows(db, ids);
    const day = new Date().toISOString().slice(0, 10);
    let queued = 0;
    let existing = 0;
    for (const r of rows) {
      const who = [[r.first_name, r.last_name].filter(Boolean).join(" ") || r.company, r.email, r.phone].filter(Boolean);
      const description = [
        extra,
        `Angebot ${r.deal_number ?? ""}${r.amount ? ` · ${r.amount.toLocaleString("de-DE")} €` : ""}`.trim(),
        who.length ? `Kontakt: ${who.join(" · ")}` : "",
        `– ${user} (Marketing Cockpit, Offene Angebote)`,
      ]
        .filter(Boolean)
        .join("\n\n");
      const w = await enqueueCrmWrite(db, {
        kind: "task",
        contactId: r.contact_id,
        payload: { title, description, dueDate: dueDateAfterBusinessDays(dueDays), priority: "medium", assignedTo, dealId: r.photovate_id },
        dedupeKey: `offer-task:${r.id}:${day}`,
        createdBy: user,
      });
      if (w.created) {
        queued++;
        await db
          .prepare(`INSERT INTO offer_actions (id, deal_id, contact_id, kind, detail, created_by, created_at) VALUES (?, ?, ?, 'task', ?, ?, ?)`)
          .bind(newId(), r.id, r.contact_id, w.id, user, new Date().toISOString())
          .run();
      } else existing++;
    }
    return c.json({ queued, existing });
  });

  app.post("/actions", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const kind = body.kind === "record" || body.kind === "template" ? body.kind : null;
    if (!kind) return c.json({ error: "invalid_kind" }, 400);
    const ids = idList(body.dealIds, TASK_BATCH);
    const db = c.env.DB;
    const user = c.get("user").email;
    const rows = await loadRows(db, ids);
    const iso = new Date().toISOString();
    if (rows.length)
      await db.batch(
        rows.map((r) =>
          db
            .prepare(`INSERT INTO offer_actions (id, deal_id, contact_id, kind, detail, created_by, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?)`)
            .bind(newId(), r.id, r.contact_id, kind, user, iso),
        ),
      );
    return c.json({ ok: true, count: rows.length });
  });

  return app;
}
