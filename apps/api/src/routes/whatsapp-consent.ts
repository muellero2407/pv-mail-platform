/**
 * WhatsApp: Einwilligung und Vorlagen (unter /api/admin/whatsapp, eingehängt in routes/whatsapp.ts).
 *  GET  /consent                         Einstellungen, Bestätigungsvorlage, Link, Zähler, letzte Anfragen
 *  PUT  /consent                         Einstellungen (Recht settings)
 *  POST /threads/:id/consent/ask         {confirm?} Zustimmung erfragen (Knöpfe im Fenster, sonst Vorlage → confirm nötig)
 *  PUT  /threads/:id/consent             {status granted|revoked, method, note} Vermerk von Hand
 *  PUT  /contacts/:id/consent            {status, method, note, phone?} Vermerk im Kontaktfenster (legt Gespräch an)
 *  GET  /templates                       Vorlagen (aus dem letzten Abgleich) + Vorschläge
 *  POST /templates/sync                  Abgleich mit Meta
 *  POST /templates                       {draft} bei Meta einreichen
 *  PUT  /templates/:id                   {fallbacks}
 *  DELETE /templates/:id                 bei Meta löschen
 *  POST /templates/:id/preview           {contactId?, values} fertiger Text + fehlende Werte
 *  POST /threads/:id/template            {templateId, values, confirm:true}
 *  POST /contacts/:id/template           {templateId, values, confirm:true}
 */
import type { Context, Hono } from "hono";
import {
  DEFAULT_CONSENT_TEMPLATE,
  SUGGESTED_WA_TEMPLATES,
  WA_CONSENT_METHODS,
  WA_MANUAL_METHODS,
  normalizeWaConsentSettings,
  normalizeWaTemplateDraft,
  waChatLink,
  waFillTemplate,
  waResolveValues,
  type WaConsentMethod,
} from "@pv/shared";
import { loadPersonalData } from "../lib/personalize.js";
import type { AppEnv } from "../types.js";
import { askConsentInThread, loadWaConsentSettings, saveWaConsentSettings, setThreadConsent } from "../whatsapp/consent.js";
import { WhatsAppError, type WhatsAppClient } from "../whatsapp/client.js";
import { createTemplate, ensureThreadForContact, findTemplate, listTemplates, sendTemplateToThread, syncTemplates } from "../whatsapp/templates.js";

type Env = AppEnv["Bindings"];

const ERR_STATUS: Record<string, 400 | 404 | 409 | 502 | 503> = {
  not_found: 404,
  not_configured: 503,
  whatsapp_error: 502,
};

export function registerWhatsAppConsentRoutes(app: Hono<AppEnv>, client: (env: Env) => Promise<WhatsAppClient | null>) {
  app.get("/consent", async (c) => {
    const db = c.env.DB;
    const settings = await loadWaConsentSettings(db);
    const template = await findTemplate(db, { name: settings.templateName });
    const counts = await db
      .prepare(`SELECT consent_status AS s, count(*) AS n FROM wa_threads WHERE consent_status IS NOT NULL GROUP BY consent_status`)
      .all<{ s: string; n: number }>();
    const reqCounts = await db
      .prepare(`SELECT status AS s, count(*) AS n FROM wa_consent_requests WHERE created_at >= ? GROUP BY status`)
      .bind(new Date(Date.now() - 30 * 86_400_000).toISOString())
      .all<{ s: string; n: number }>();
    const recent = await db
      .prepare(
        `SELECT r.id, r.kind, r.source, r.status, r.error, r.created_at, r.sent_at, r.answered_at, r.contact_id, r.thread_id,
                c.first_name, c.last_name, c.company
         FROM wa_consent_requests r LEFT JOIN contacts c ON c.id = r.contact_id ORDER BY r.created_at DESC LIMIT 30`,
      )
      .all();
    return c.json({
      settings,
      template,
      suggestedTemplate: DEFAULT_CONSENT_TEMPLATE,
      link: waChatLink(settings.businessPhone, settings.linkText),
      threads: Object.fromEntries(counts.results.map((r) => [r.s, r.n])),
      requests30: Object.fromEntries(reqCounts.results.map((r) => [r.s, r.n])),
      recent: recent.results,
      configured: !!(await client(c.env)),
    });
  });

  app.put("/consent", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const settings = normalizeWaConsentSettings(body);
    await saveWaConsentSettings(c.env.DB, settings, c.get("user").email, new Date().toISOString());
    return c.json({ ok: true, settings });
  });

  app.post("/threads/:id/consent/ask", async (c) => {
    const wa = await client(c.env);
    if (!wa) return c.json({ error: "not_configured" }, 503);
    const body = (await c.req.json().catch(() => ({}))) as { confirm?: unknown };
    const r = await askConsentInThread(c.env.DB, wa, {
      threadId: c.req.param("id"),
      by: c.get("user").email,
      allowTemplate: body.confirm === true,
      now: new Date().toISOString(),
    });
    if (r.ok) return c.json(r);
    return c.json({ error: r.error, message: r.message }, ERR_STATUS[r.error] ?? 409);
  });

  const manual = async (c: { req: { json: () => Promise<unknown> } }) => {
    const body = ((await c.req.json().catch(() => ({}))) ?? {}) as { status?: unknown; method?: unknown; note?: unknown; phone?: unknown };
    const status: "granted" | "revoked" | null = body.status === "granted" ? "granted" : body.status === "revoked" ? "revoked" : null;
    const method = (WA_CONSENT_METHODS as readonly string[]).includes(String(body.method)) ? (body.method as WaConsentMethod) : null;
    const note = typeof body.note === "string" ? body.note.trim().slice(0, 300) : "";
    return { status, method, note, phone: typeof body.phone === "string" ? body.phone : null };
  };

  app.put("/threads/:id/consent", async (c) => {
    const b = await manual(c);
    if (!b.status) return c.json({ error: "invalid_status" }, 400);
    if (b.status === "granted" && (!b.method || !WA_MANUAL_METHODS.includes(b.method))) return c.json({ error: "invalid_method" }, 400);
    if (b.status === "granted" && b.note.length < 5) return c.json({ error: "note_required" }, 400);
    const ok = await setThreadConsent(c.env.DB, {
      threadId: c.req.param("id"),
      status: b.status,
      method: b.status === "granted" ? b.method! : "admin",
      source: b.note || null,
      text: b.note || null,
      by: c.get("user").email,
      now: new Date().toISOString(),
    });
    return ok ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
  });

  app.put("/contacts/:id/consent", async (c) => {
    const b = await manual(c);
    if (!b.status) return c.json({ error: "invalid_status" }, 400);
    if (b.status === "granted" && (!b.method || !WA_MANUAL_METHODS.includes(b.method))) return c.json({ error: "invalid_method" }, 400);
    if (b.status === "granted" && b.note.length < 5) return c.json({ error: "note_required" }, 400);
    const db = c.env.DB;
    const now = new Date().toISOString();
    const contactId = c.req.param("id");
    const exists = await db.prepare(`SELECT 1 AS x FROM contacts WHERE id = ?`).bind(contactId).first();
    if (!exists) return c.json({ error: "not_found" }, 404);
    const t = await ensureThreadForContact(db, contactId, b.phone, now);
    if ("error" in t) return c.json({ error: t.error }, 400);
    await setThreadConsent(db, {
      threadId: t.id,
      status: b.status,
      method: b.status === "granted" ? b.method! : "admin",
      source: b.note || null,
      text: b.note || null,
      by: c.get("user").email,
      now,
    });
    return c.json({ ok: true, threadId: t.id });
  });

  // ---------------------------------------------------------------- Vorlagen

  app.get("/templates", async (c) => {
    const db = c.env.DB;
    const synced = await db.prepare(`SELECT value FROM settings WHERE key = 'wa_templates_synced'`).first<{ value: string }>();
    return c.json({
      templates: await listTemplates(db),
      syncedAt: synced?.value ?? null,
      suggestions: [{ ...DEFAULT_CONSENT_TEMPLATE, title: "Bestätigung der Einwilligung" }, ...SUGGESTED_WA_TEMPLATES],
      configured: !!(await client(c.env)),
    });
  });

  app.post("/templates/sync", async (c) => {
    const wa = await client(c.env);
    if (!wa) return c.json({ error: "not_configured" }, 503);
    try {
      const r = await syncTemplates(c.env.DB, wa, new Date().toISOString());
      return c.json({ ok: true, ...r });
    } catch (e) {
      return c.json({ error: "whatsapp_error", message: e instanceof Error ? e.message : String(e) }, 502);
    }
  });

  app.post("/templates", async (c) => {
    const wa = await client(c.env);
    if (!wa) return c.json({ error: "not_configured" }, 503);
    const { draft, errors } = normalizeWaTemplateDraft(await c.req.json().catch(() => ({})));
    if (errors.length) return c.json({ error: "invalid_template", errors }, 400);
    const db = c.env.DB;
    if (await db.prepare(`SELECT 1 AS x FROM wa_templates WHERE name = ?`).bind(draft.name).first()) return c.json({ error: "name_taken" }, 409);
    try {
      const t = await createTemplate(db, wa, draft, c.get("user").email, new Date().toISOString());
      return c.json({ ok: true, template: t });
    } catch (e) {
      return c.json({ error: "whatsapp_error", message: e instanceof Error ? e.message : String(e) }, e instanceof WhatsAppError && e.status < 500 ? 400 : 502);
    }
  });

  app.put("/templates/:id", async (c) => {
    const db = c.env.DB;
    const t = await findTemplate(db, { id: c.req.param("id") });
    if (!t) return c.json({ error: "not_found" }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { fallbacks?: unknown };
    const raw = (body.fallbacks && typeof body.fallbacks === "object" ? body.fallbacks : {}) as Record<string, unknown>;
    const fallbacks: Record<string, string> = {};
    for (const v of t.variables) {
      const f = typeof raw[v] === "string" ? (raw[v] as string).trim().slice(0, 100) : "";
      if (f) fallbacks[v] = f;
    }
    await db.prepare(`UPDATE wa_templates SET fallbacks = ? WHERE id = ?`).bind(JSON.stringify(fallbacks), t.id).run();
    return c.json({ ok: true, fallbacks });
  });

  app.delete("/templates/:id", async (c) => {
    const db = c.env.DB;
    const t = await findTemplate(db, { id: c.req.param("id") });
    if (!t) return c.json({ error: "not_found" }, 404);
    const settings = await loadWaConsentSettings(db);
    if (settings.enabled && settings.templateName === t.name) return c.json({ error: "in_use_consent" }, 409);
    const used = await db
      .prepare(`SELECT id, name FROM automations WHERE status <> 'archived' AND instr(definition, ?) > 0 LIMIT 5`)
      .bind(`"templateName":"${t.name}"`)
      .all<{ id: string; name: string }>();
    if (used.results.length) return c.json({ error: "in_use_automation", usedBy: used.results }, 409);
    const wa = await client(c.env);
    if (!wa) return c.json({ error: "not_configured" }, 503);
    try {
      await wa.deleteTemplate(t.name, t.metaId);
    } catch (e) {
      // Bei Meta schon weg → trotzdem bei uns entfernen.
      if (!(e instanceof WhatsAppError && e.status === 404)) return c.json({ error: "whatsapp_error", message: e instanceof Error ? e.message : String(e) }, 502);
    }
    await db.prepare(`DELETE FROM wa_templates WHERE name = ?`).bind(t.name).run();
    return c.json({ ok: true });
  });

  app.post("/templates/:id/preview", async (c) => {
    const db = c.env.DB;
    const t = await findTemplate(db, { id: c.req.param("id") });
    if (!t) return c.json({ error: "not_found" }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { contactId?: unknown; values?: unknown };
    const person = typeof body.contactId === "string" ? await loadPersonalData(db, body.contactId, null) : null;
    const values = cleanValues(body.values);
    const r = waResolveValues(t.variables, person, values, t.fallbacks);
    return c.json({ text: waFillTemplate(t.body, r.values), values: r.values, missing: r.missing });
  });

  const sendTemplate = async (c: Context<AppEnv>, threadOf: (now: string) => Promise<{ id: string } | { error: string }>) => {
    const body = (await c.req.json().catch(() => ({}))) as { templateId?: unknown; values?: unknown; confirm?: unknown };
    if (body.confirm !== true) return c.json({ error: "confirm_required" }, 400);
    const wa = await client(c.env);
    if (!wa) return c.json({ error: "not_configured" }, 503);
    const db = c.env.DB;
    const t = typeof body.templateId === "string" ? await findTemplate(db, { id: body.templateId }) : null;
    if (!t) return c.json({ error: "template_not_found" }, 404);
    const settings = await loadWaConsentSettings(db);
    if (t.name === settings.templateName) return c.json({ error: "use_consent_ask" }, 400);
    const now = new Date().toISOString();
    const thread = await threadOf(now);
    if ("error" in thread) return c.json({ error: thread.error }, thread.error === "not_found" ? 404 : 400);
    const r = await sendTemplateToThread(db, wa, { threadId: thread.id, template: t, values: cleanValues(body.values), by: c.get("user").email, kind: "manual", requireConsent: true, now });
    if (r.ok) return c.json({ ok: true, id: r.id, threadId: thread.id });
    if (r.error === "whatsapp_error") return c.json({ error: r.error, message: r.message, hint: r.hint }, 502);
    return c.json({ error: r.error, missing: r.missing }, r.error === "not_found" ? 404 : 409);
  };

  app.post("/threads/:id/template", (c) =>
    sendTemplate(c, async () => {
      const t = await c.env.DB.prepare(`SELECT id FROM wa_threads WHERE id = ?`).bind(c.req.param("id")).first<{ id: string }>();
      return t ?? { error: "not_found" };
    }),
  );

  app.post("/contacts/:id/template", (c) =>
    sendTemplate(c, async (now) => {
      const exists = await c.env.DB.prepare(`SELECT 1 AS x FROM contacts WHERE id = ?`).bind(c.req.param("id")).first();
      if (!exists) return { error: "not_found" };
      return ensureThreadForContact(c.env.DB, c.req.param("id"), null, now);
    }),
  );
}

function cleanValues(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (v && typeof v === "object")
    for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 20)) if (typeof x === "string" && /^[a-z_0-9]{1,40}$/.test(k)) out[k] = x.slice(0, 300);
  return out;
}
