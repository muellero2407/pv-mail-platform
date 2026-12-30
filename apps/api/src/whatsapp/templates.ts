/**
 * WhatsApp-Vorlagen: Abgleich mit Meta, Anlegen/Löschen und Senden an ein Gespräch.
 * Senden nur mit Einwilligung (wa_threads.consent_status = granted) – Ausnahme: die Bestätigungsanfrage selbst
 * (Formular-Häkchen bzw. „Zustimmung erfragen“), siehe consent.ts.
 */
import {
  WA_ERROR_HINT,
  waExampleValue,
  waFillTemplate,
  waLikelyMobile,
  waResolveValues,
  waTemplateVariables,
  type PersonalData,
  type WaTemplateDraft,
} from "@pv/shared";
import { normalizePhone } from "../leads/landingpage.js";
import { insertEventStmt } from "../lib/events.js";
import { newId } from "../lib/ids.js";
import { loadPersonalData } from "../lib/personalize.js";
import { WhatsAppError, type MetaTemplate, type WhatsAppClient } from "./client.js";

export const WA_TEMPLATE_LANGUAGE = "de";

export interface WaTemplateRow {
  id: string;
  meta_id: string | null;
  name: string;
  language: string;
  category: string | null;
  status: string;
  param_format: string;
  body: string;
  footer: string | null;
  buttons: string;
  variables: string;
  fallbacks: string;
  sendable: number;
  rejected_reason: string | null;
  created_by: string | null;
  created_at: string;
  synced_at: string | null;
}

export interface WaTemplate {
  id: string;
  metaId: string | null;
  name: string;
  language: string;
  category: string | null;
  status: string;
  paramFormat: "NAMED" | "POSITIONAL";
  body: string;
  footer: string | null;
  buttons: string[];
  variables: string[];
  fallbacks: Record<string, string>;
  sendable: boolean;
  rejectedReason: string | null;
  createdBy: string | null;
  createdAt: string;
  syncedAt: string | null;
}

const parse = <T>(v: string, d: T): T => {
  try {
    return JSON.parse(v) as T;
  } catch {
    return d;
  }
};

export function toTemplate(r: WaTemplateRow): WaTemplate {
  return {
    id: r.id,
    metaId: r.meta_id,
    name: r.name,
    language: r.language,
    category: r.category,
    status: r.status,
    paramFormat: r.param_format === "POSITIONAL" ? "POSITIONAL" : "NAMED",
    body: r.body,
    footer: r.footer,
    buttons: parse<string[]>(r.buttons, []),
    variables: parse<string[]>(r.variables, []),
    fallbacks: parse<Record<string, string>>(r.fallbacks, {}),
    sendable: r.sendable === 1,
    rejectedReason: r.rejected_reason && r.rejected_reason !== "NONE" ? r.rejected_reason : null,
    createdBy: r.created_by,
    createdAt: r.created_at,
    syncedAt: r.synced_at,
  };
}

export async function listTemplates(db: D1Database): Promise<WaTemplate[]> {
  const rows = await db.prepare(`SELECT * FROM wa_templates ORDER BY name, language`).all<WaTemplateRow>();
  return rows.results.map(toTemplate);
}

export async function findTemplate(db: D1Database, by: { id?: string; name?: string }): Promise<WaTemplate | null> {
  const row = by.id
    ? await db.prepare(`SELECT * FROM wa_templates WHERE id = ?`).bind(by.id).first<WaTemplateRow>()
    : await db
        .prepare(`SELECT * FROM wa_templates WHERE name = ? ORDER BY (language = ?) DESC, (status = 'APPROVED') DESC LIMIT 1`)
        .bind(by.name ?? "", WA_TEMPLATE_LANGUAGE)
        .first<WaTemplateRow>();
  return row ? toTemplate(row) : null;
}

/** Meta-Antwort → Felder für unsere Tabelle. */
export function fromMeta(t: MetaTemplate): Omit<WaTemplateRow, "id" | "fallbacks" | "created_by" | "created_at" | "synced_at"> {
  const comps = t.components ?? [];
  const body = comps.find((c) => c.type === "BODY")?.text ?? "";
  const header = comps.find((c) => c.type === "HEADER");
  const footer = comps.find((c) => c.type === "FOOTER")?.text ?? null;
  const btns = comps.find((c) => c.type === "BUTTONS")?.buttons ?? [];
  const variables = waTemplateVariables(body);
  // Im Cockpit sendbar: keine Kopfzeile mit Bild/Datei oder Variable, keine Knöpfe mit Variablen (bräuchten eigene Parameter).
  const headerOk = !header || (header.format === "TEXT" && !/\{\{/.test(header.text ?? ""));
  const buttonsOk = btns.every((b) => !/\{\{/.test(b.url ?? "") && !/\{\{/.test(b.text ?? "") && b.type !== "OTP" && b.type !== "COPY_CODE" && b.type !== "FLOW");
  const positional = t.parameter_format === "POSITIONAL" || (variables.length > 0 && variables.every((v) => /^\d+$/.test(v)));
  return {
    meta_id: t.id ?? null,
    name: String(t.name ?? ""),
    language: String(t.language ?? ""),
    category: t.category ?? null,
    status: String(t.status ?? "PENDING"),
    param_format: positional ? "POSITIONAL" : "NAMED",
    body: header?.format === "TEXT" && header.text ? `*${header.text}*\n${body}` : body,
    footer,
    buttons: JSON.stringify(btns.filter((b) => b.type === "QUICK_REPLY").map((b) => String(b.text ?? ""))),
    variables: JSON.stringify(variables),
    sendable: headerOk && buttonsOk ? 1 : 0,
    rejected_reason: t.rejected_reason ?? null,
  };
}

/** Abgleich mit Meta: neue übernehmen, vorhandene aktualisieren (Ersatztexte bleiben), bei Meta gelöschte entfernen. */
export async function syncTemplates(db: D1Database, wa: WhatsAppClient, now: string): Promise<{ total: number; added: number; removed: number }> {
  const remote = (await wa.listTemplatesFull()).filter((t) => t.name && t.language);
  const local = await db.prepare(`SELECT id, name, language FROM wa_templates`).all<{ id: string; name: string; language: string }>();
  const key = (n: string, l: string) => `${n}\u0000${l}`;
  const localKeys = new Map(local.results.map((r) => [key(r.name, r.language), r.id]));
  const seen = new Set<string>();
  const stmts: D1PreparedStatement[] = [];
  let added = 0;
  for (const t of remote) {
    const f = fromMeta(t);
    const k = key(f.name, f.language);
    seen.add(k);
    if (!localKeys.has(k)) added++;
    stmts.push(
      db
        .prepare(
          `INSERT INTO wa_templates (id, meta_id, name, language, category, status, param_format, body, footer, buttons, variables, fallbacks, sendable, rejected_reason, created_at, synced_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?)
           ON CONFLICT(name, language) DO UPDATE SET meta_id = excluded.meta_id, category = excluded.category, status = excluded.status,
             param_format = excluded.param_format, body = excluded.body, footer = excluded.footer, buttons = excluded.buttons,
             variables = excluded.variables, sendable = excluded.sendable, rejected_reason = excluded.rejected_reason, synced_at = excluded.synced_at`,
        )
        .bind(newId(), f.meta_id, f.name, f.language, f.category, f.status, f.param_format, f.body, f.footer, f.buttons, f.variables, f.sendable, f.rejected_reason, now, now),
    );
  }
  const gone = local.results.filter((r) => !seen.has(key(r.name, r.language)));
  for (const g of gone) stmts.push(db.prepare(`DELETE FROM wa_templates WHERE id = ?`).bind(g.id));
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('wa_templates_synced', ?, ?, 'system')
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(now, now)
    .run();
  return { total: remote.length, added, removed: gone.length };
}

/** Vorlage bei Meta einreichen und speichern (Status zunächst meist PENDING). */
export async function createTemplate(db: D1Database, wa: WhatsAppClient, d: WaTemplateDraft, by: string, now: string): Promise<WaTemplate> {
  const variables = waTemplateVariables(d.body);
  const r = await wa.createTemplate({
    name: d.name,
    language: WA_TEMPLATE_LANGUAGE,
    category: d.category,
    body: d.body,
    bodyExamples: variables.map((v) => ({ name: v, example: waExampleValue(v) })),
    footer: d.footer,
    buttons: d.buttons,
  });
  const id = newId();
  await db.batch([
    db
      .prepare(
        `INSERT INTO wa_templates (id, meta_id, name, language, category, status, param_format, body, footer, buttons, variables, fallbacks, sendable, created_by, created_at, synced_at)
         VALUES (?, ?, ?, ?, ?, ?, 'NAMED', ?, ?, ?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT(name, language) DO UPDATE SET meta_id = excluded.meta_id, category = excluded.category, status = excluded.status, body = excluded.body,
           footer = excluded.footer, buttons = excluded.buttons, variables = excluded.variables, fallbacks = excluded.fallbacks, synced_at = excluded.synced_at`,
      )
      .bind(id, r.id, d.name, WA_TEMPLATE_LANGUAGE, r.category, r.status, d.body, d.footer || null, JSON.stringify(d.buttons), JSON.stringify(variables), JSON.stringify(d.fallbacks), by, now, now),
    insertEventStmt(db, { type: "whatsapp.template_created", channel: "whatsapp", data: { name: d.name, category: r.category, by }, occurredAt: now }),
  ]);
  return (await findTemplate(db, { name: d.name }))!;
}

/** Gespräch zur Nummer eines Kontakts (vorhandenes nach Telefonnummer, sonst neu). */
export async function ensureThreadForContact(
  db: D1Database,
  contactId: string,
  phone: string | null,
  now: string,
): Promise<{ id: string; created: boolean } | { error: "no_phone" | "no_mobile" }> {
  const existing = await db
    .prepare(`SELECT id FROM wa_threads WHERE contact_id = ? ORDER BY (consent_status = 'granted') DESC, last_message_at DESC LIMIT 1`)
    .bind(contactId)
    .first<{ id: string }>();
  if (existing) return { id: existing.id, created: false };
  let p = phone;
  if (!p) {
    const c = await db.prepare(`SELECT phone FROM contacts WHERE id = ?`).bind(contactId).first<{ phone: string | null }>();
    p = c?.phone ?? null;
  }
  const e164 = normalizePhone(p);
  if (!e164) return { error: "no_phone" };
  if (!waLikelyMobile(e164)) return { error: "no_mobile" };
  const byPhone = await db.prepare(`SELECT id, contact_id FROM wa_threads WHERE wa_phone = ? ORDER BY updated_at DESC LIMIT 1`).bind(e164).first<{
    id: string;
    contact_id: string | null;
  }>();
  if (byPhone) {
    if (!byPhone.contact_id) await db.prepare(`UPDATE wa_threads SET contact_id = ?, updated_at = ? WHERE id = ?`).bind(contactId, now, byPhone.id).run();
    return { id: byPhone.id, created: false };
  }
  const id = newId();
  await db
    .prepare(
      `INSERT INTO wa_threads (id, wa_user_id, wa_phone, profile_name, contact_id, contact_manual, last_inbound_at, last_message_at, last_preview, unread, status, created_at, updated_at)
       VALUES (?, NULL, ?, NULL, ?, 0, NULL, NULL, NULL, 0, 'done', ?, ?)`,
    )
    .bind(id, e164, contactId, now, now)
    .run();
  return { id, created: true };
}

export type TemplateSendResult =
  | { ok: true; id: string; wamid: string; text: string }
  | { ok: false; error: "not_found" | "no_phone" | "suppressed" | "no_consent" | "template_unavailable" | "missing_values"; missing?: string[] }
  | { ok: false; error: "whatsapp_error"; message: string; hint: string | null; retryable: boolean };

/**
 * Vorlage an ein Gespräch senden und protokollieren.
 * `requireConsent` false nur für die Bestätigungsanfrage (Einwilligung wird gerade erst eingeholt).
 */
export async function sendTemplateToThread(
  db: D1Database,
  wa: WhatsAppClient,
  o: {
    threadId: string;
    template: WaTemplate;
    values: Record<string, string>;
    by: string;
    kind: "manual" | "automation" | "consent";
    requireConsent: boolean;
    person?: PersonalData | null;
    now: string;
  },
): Promise<TemplateSendResult> {
  const t = await db.prepare(`SELECT id, wa_phone, contact_id, consent_status FROM wa_threads WHERE id = ?`).bind(o.threadId).first<{
    id: string;
    wa_phone: string | null;
    contact_id: string | null;
    consent_status: string | null;
  }>();
  if (!t) return { ok: false, error: "not_found" };
  if (!t.wa_phone) return { ok: false, error: "no_phone" };
  if (o.template.status !== "APPROVED" || !o.template.sendable) return { ok: false, error: "template_unavailable" };
  const blocked = await db.prepare(`SELECT 1 AS x FROM suppressions WHERE channel = 'whatsapp' AND address = ?`).bind(t.wa_phone).first();
  if (blocked) return { ok: false, error: "suppressed" };
  if (o.requireConsent && t.consent_status !== "granted") return { ok: false, error: "no_consent" };
  const person = o.person !== undefined ? o.person : t.contact_id ? await loadPersonalData(db, t.contact_id, null) : null;
  const { values, missing } = waResolveValues(o.template.variables, person, o.values, o.template.fallbacks);
  if (missing.length) return { ok: false, error: "missing_values", missing };
  const text = [waFillTemplate(o.template.body, values), o.template.footer ? `_${o.template.footer}_` : "", o.template.buttons.map((b) => `[${b}]`).join(" ")]
    .filter(Boolean)
    .join("\n\n");
  const params = o.template.variables.map((v) => ({ name: o.template.paramFormat === "NAMED" ? v : null, text: values[v]! }));
  const msgId = newId();
  let wamid: string;
  try {
    wamid = await wa.sendTemplate(t.wa_phone, o.template.name, o.template.language, params);
  } catch (e) {
    const err = e instanceof WhatsAppError ? e : null;
    const message = e instanceof Error ? e.message : String(e);
    await db
      .prepare(
        `INSERT INTO wa_messages (id, thread_id, direction, type, body, status, error_code, error_title, sent_by, created_at, status_at, template_name)
         VALUES (?, ?, 'out', 'template', ?, 'failed', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(msgId, t.id, text, err?.code ?? null, message.slice(0, 300), o.by, o.now, o.now, o.template.name)
      .run();
    return {
      ok: false,
      error: "whatsapp_error",
      message,
      hint: err?.code ? WA_ERROR_HINT[err.code] ?? null : null,
      retryable: !err || err.status >= 500 || err.status === 429,
    };
  }
  await db.batch([
    db
      .prepare(
        `INSERT INTO wa_messages (id, thread_id, direction, wamid, type, body, status, sent_by, created_at, status_at, template_name)
         VALUES (?, ?, 'out', ?, 'template', ?, 'accepted', ?, ?, ?, ?)`,
      )
      .bind(msgId, t.id, wamid, text, o.by, o.now, o.now, o.template.name),
    db
      .prepare(`UPDATE wa_threads SET last_message_at = ?, last_preview = ?, updated_at = ? WHERE id = ?`)
      .bind(o.now, `Vorlage: ${waFillTemplate(o.template.body, values).replace(/\s+/g, " ").slice(0, 120)}`, o.now, t.id),
    insertEventStmt(db, {
      type: "whatsapp.sent",
      channel: "whatsapp",
      contactId: t.contact_id,
      data: { threadId: t.id, by: o.by, kind: o.kind === "manual" ? "template" : o.kind, template: o.template.name },
      occurredAt: o.now,
    }),
  ]);
  return { ok: true, id: msgId, wamid, text };
}
