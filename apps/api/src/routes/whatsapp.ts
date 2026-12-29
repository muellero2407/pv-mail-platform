/**
 * WhatsApp-Postfach (Phase 7, Etappe 1). Lesen: alle mit „Ansehen“; antworten/zuordnen: contacts.edit.
 *  GET  /status                 Einrichtung (welche Angaben fehlen), Zähler
 *  POST /status/test            Verbindung prüfen (Vorlagenliste lesen) – ändert nichts
 *  PUT  /settings               {messagingAccountId} Messaging-Konto für den Versand (Recht settings)
 *  GET  /icebreakers           Eisbrecher (Einstellungen + Stand bei Meta)
 *  PUT  /icebreakers           {items, afterHoursNote} → an Meta übertragen und speichern (Recht settings)
 *  POST /status/subscribe       {confirm:true} App beim WhatsApp-Konto für Webhooks anmelden (Recht settings)
 *  GET  /threads?filter=open|done|unread|all&q=
 *  GET  /threads/:id            Verlauf (setzt „ungelesen“ zurück, meldet „gelesen“ an WhatsApp)
 *  POST /threads/:id/reply      {text} – nur im 24-Stunden-Fenster
 *  PUT  /threads/:id            {contactId?|null, status?}
 *  GET  /contacts/:id           Gespräche eines Kontakts (Kontaktfenster)
 */
import { Hono } from "hono";
import { WA_ERROR_HINT, WA_TEXT_MAX, waWindowEndsAt, waWindowOpen } from "@pv/shared";
import { newId } from "../lib/ids.js";
import { insertEventStmt } from "../lib/events.js";
import type { AppDeps, AppEnv } from "../types.js";
import { sendThreadText } from "../whatsapp/send.js";
import { loadIceBreakers, saveIceBreakers } from "../whatsapp/icebreakers.js";
import { loadInterests } from "../tracking/interests.js";
import { SUGGESTED_WA_ICEBREAKERS, normalizeWaIceBreakers } from "@pv/shared";
import { notifyRecipients } from "../leads/notify.js";
import { WhatsAppClient, WhatsAppError, loadWhatsAppSettings, normalizeMessagingAccountId, saveWhatsAppSettings, whatsAppConfig } from "../whatsapp/client.js";

const THREAD_COLUMNS = `t.id, t.wa_phone, t.profile_name, t.contact_id, t.contact_manual, t.last_inbound_at, t.last_message_at, t.last_preview,
  t.unread, t.status, t.created_at, t.topic,
  c.first_name, c.last_name, c.company, c.email, c.status AS contact_status, c.photovate_id`;

type ThreadRow = Record<string, unknown> & { last_inbound_at: string | null };
const withWindow = (t: ThreadRow) => ({ ...t, windowOpen: waWindowOpen(t.last_inbound_at), windowEndsAt: waWindowEndsAt(t.last_inbound_at) });

export function whatsappRoutes(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const client = async (env: AppEnv["Bindings"]) => {
    const cfg = whatsAppConfig(env);
    if (!cfg) return null;
    const settings = await loadWhatsAppSettings(env.DB);
    return new WhatsAppClient({ ...cfg, messagingAccountId: settings.messagingAccountId }, deps.whatsappFetch);
  };

  app.get("/status", async (c) => {
    const env = c.env;
    const counts = await env.DB.prepare(
      `SELECT COUNT(*) AS threads, coalesce(SUM(status = 'open'), 0) AS open, coalesce(SUM(unread > 0), 0) AS unread FROM wa_threads`,
    ).first<{ threads: number; open: number; unread: number }>();
    return c.json({
      configured: !!whatsAppConfig(env),
      missing: [
        !(env.WHATSAPP_ACCESS_TOKEN ?? "").trim() && "WHATSAPP_ACCESS_TOKEN",
        !/^\d{5,30}$/.test((env.WHATSAPP_PHONE_NUMBER_ID ?? "").trim()) && "WHATSAPP_PHONE_NUMBER_ID",
        !/^\d{5,30}$/.test((env.WHATSAPP_BUSINESS_ACCOUNT_ID ?? "").trim()) && "WHATSAPP_BUSINESS_ACCOUNT_ID",
      ].filter(Boolean),
      webhookUrl: `${(env.PUBLIC_BASE_URL ?? "").replace(/\/$/, "")}/webhooks/whatsapp`,
      settings: await loadWhatsAppSettings(env.DB),
      counts: counts ?? { threads: 0, open: 0, unread: 0 },
    });
  });

  app.post("/status/test", async (c) => {
    const wa = (await client(c.env));
    if (!wa) return c.json({ ok: false, error: "not_configured" }, 400);
    // Einzelschritte (Token, Nummer, Konto), damit ein Fehler zeigt, woran es liegt.
    const r = await wa.diagnose();
    return c.json({ ok: r.checks.every((x) => ["webhook", "health", "owner", "funding"].includes(x.key) || x.ok !== false), ...r });
  });

  app.put("/settings", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { messagingAccountId?: unknown };
    const raw = String(body.messagingAccountId ?? "").trim();
    const id = normalizeMessagingAccountId(raw);
    if (raw && !id) return c.json({ error: "invalid_messaging_account_id" }, 400);
    const by = c.get("user").email;
    await saveWhatsAppSettings(c.env.DB, { messagingAccountId: id }, by, new Date().toISOString());
    await insertEventStmt(c.env.DB, { type: "whatsapp.settings_updated", data: { by, messagingAccount: !!id } }).run();
    return c.json({ ok: true, settings: { messagingAccountId: id } });
  });

  app.post("/status/subscribe", async (c) => {
    const wa = (await client(c.env));
    if (!wa) return c.json({ ok: false, error: "not_configured" }, 400);
    const body = (await c.req.json().catch(() => ({}))) as { confirm?: boolean };
    if (body.confirm !== true) return c.json({ error: "confirm_required" }, 400);
    try {
      const ok = await wa.subscribeApp();
      await insertEventStmt(c.env.DB, { type: "whatsapp.subscribed", data: { by: c.get("user")?.email ?? null, ok } }).run();
      return c.json({ ok });
    } catch (e) {
      return c.json({ ok: false, error: "whatsapp_error", message: e instanceof Error ? e.message : String(e) }, 502);
    }
  });

  app.get("/threads", async (c) => {
    const filter = c.req.query("filter") ?? "open";
    const q = (c.req.query("q") ?? "").trim().toLowerCase().slice(0, 60);
    const where: string[] = [];
    const binds: unknown[] = [];
    if (filter === "open") where.push(`t.status = 'open'`);
    else if (filter === "done") where.push(`t.status = 'done'`);
    else if (filter === "unread") where.push(`t.unread > 0`);
    if (q) {
      where.push(
        `(instr(lower(coalesce(t.profile_name,'')), ?) > 0 OR instr(coalesce(t.wa_phone,''), ?) > 0
          OR instr(lower(coalesce(c.first_name,'') || ' ' || coalesce(c.last_name,'') || ' ' || coalesce(c.company,'')), ?) > 0)`,
      );
      binds.push(q, q.replace(/[^\d+]/g, "") || q, q);
    }
    const rows = await c.env.DB.prepare(
      `SELECT ${THREAD_COLUMNS} FROM wa_threads t LEFT JOIN contacts c ON c.id = t.contact_id
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY t.last_message_at DESC LIMIT 200`,
    )
      .bind(...binds)
      .all<ThreadRow>();
    return c.json({ threads: rows.results.map(withWindow), configured: !!whatsAppConfig(c.env) });
  });

  app.get("/threads/:id", async (c) => {
    const id = c.req.param("id");
    const db = c.env.DB;
    const thread = await db.prepare(`SELECT ${THREAD_COLUMNS} FROM wa_threads t LEFT JOIN contacts c ON c.id = t.contact_id WHERE t.id = ?`).bind(id).first<ThreadRow>();
    if (!thread) return c.json({ error: "not_found" }, 404);
    const msgs = await db
      .prepare(
        `SELECT id, direction, wamid, type, body, status, error_code, error_title, sent_by, created_at, status_at
         FROM wa_messages WHERE thread_id = ? ORDER BY created_at DESC LIMIT 300`,
      )
      .bind(id)
      .all<{ direction: string; wamid: string | null; status: string; error_code: number | null }>();
    if (Number(thread.unread) > 0) {
      await db.prepare(`UPDATE wa_threads SET unread = 0 WHERE id = ?`).bind(id).run();
      // „Gelesen“ an WhatsApp melden (markiert auch ältere Nachrichten des Gesprächs); Fehler sind hier unwichtig.
      const lastIn = msgs.results.find((m) => m.direction === "in" && m.wamid && m.status === "received");
      const wa = (await client(c.env));
      if (lastIn && wa) {
        try {
          await wa.markRead(lastIn.wamid!);
          await db.prepare(`UPDATE wa_messages SET status = 'read' WHERE thread_id = ? AND direction = 'in' AND status = 'received'`).bind(id).run();
        } catch (e) {
          console.warn("WhatsApp: gelesen melden fehlgeschlagen", e instanceof Error ? e.message : "");
        }
      }
    }
    return c.json({
      thread: withWindow({ ...thread, unread: 0 }),
      messages: msgs.results.reverse().map((m) => ({ ...m, errorHint: m.error_code ? WA_ERROR_HINT[m.error_code] ?? null : null })),
      configured: !!whatsAppConfig(c.env),
    });
  });

  app.post("/threads/:id/reply", async (c) => {
    const id = c.req.param("id");
    const db = c.env.DB;
    const body = (await c.req.json().catch(() => ({}))) as { text?: unknown };
    const text = typeof body.text === "string" ? body.text.replace(/\r\n/g, "\n").trim() : "";
    if (!text) return c.json({ error: "text_required" }, 400);
    if (text.length > WA_TEXT_MAX) return c.json({ error: "text_too_long", max: WA_TEXT_MAX }, 400);
    const wa = await client(c.env);
    if (!wa) {
      const exists = await db.prepare(`SELECT 1 AS x FROM wa_threads WHERE id = ?`).bind(id).first();
      return exists ? c.json({ error: "not_configured" }, 503) : c.json({ error: "not_found" }, 404);
    }
    const r = await sendThreadText(db, wa, id, text, c.get("user").email, "reply");
    if (r.ok) return c.json({ ok: true, id: r.id });
    if (r.error === "whatsapp_error") return c.json({ error: r.error, message: r.message, hint: r.hint }, 502);
    return c.json({ error: r.error }, r.error === "not_found" ? 404 : 409);
  });

  app.put("/threads/:id", async (c) => {
    const id = c.req.param("id");
    const db = c.env.DB;
    const body = (await c.req.json().catch(() => ({}))) as { contactId?: unknown; status?: unknown };
    const thread = await db.prepare(`SELECT id FROM wa_threads WHERE id = ?`).bind(id).first();
    if (!thread) return c.json({ error: "not_found" }, 404);
    const now = new Date().toISOString();
    if (body.status !== undefined) {
      if (body.status !== "open" && body.status !== "done") return c.json({ error: "invalid_status" }, 400);
      await db.prepare(`UPDATE wa_threads SET status = ?, updated_at = ? WHERE id = ?`).bind(body.status, now, id).run();
    }
    if (body.contactId !== undefined) {
      if (body.contactId === null) {
        await db.prepare(`UPDATE wa_threads SET contact_id = NULL, contact_manual = 1, updated_at = ? WHERE id = ?`).bind(now, id).run();
      } else {
        if (typeof body.contactId !== "string") return c.json({ error: "invalid_contact" }, 400);
        const ct = await db.prepare(`SELECT id FROM contacts WHERE id = ?`).bind(body.contactId).first();
        if (!ct) return c.json({ error: "invalid_contact" }, 400);
        await db.prepare(`UPDATE wa_threads SET contact_id = ?, contact_manual = 1, updated_at = ? WHERE id = ?`).bind(body.contactId, now, id).run();
      }
    }
    return c.json({ ok: true });
  });

  app.get("/icebreakers", async (c) => {
    const db = c.env.DB;
    const [settings, interests] = await Promise.all([loadIceBreakers(db), loadInterests(db)]);
    let live: string[] | null = null;
    let liveError: string | null = null;
    const wa = await client(c.env);
    if (wa) {
      try {
        live = (await wa.getConversationalAutomation()).prompts;
      } catch (e) {
        liveError = e instanceof Error ? e.message : String(e);
      }
    }
    return c.json({ settings, live, liveError, interests, suggestions: SUGGESTED_WA_ICEBREAKERS, defaultNotify: notifyRecipients(c.env) });
  });

  app.put("/icebreakers", async (c) => {
    const db = c.env.DB;
    const body = await c.req.json().catch(() => ({}));
    const { settings, errors } = normalizeWaIceBreakers(body);
    if (errors.length)
      return c.json({ error: "invalid", errors, message: errors.map((x) => `Eisbrecher ${x.index + 1}: ${x.message}`).join(" ") }, 400);
    const wa = await client(c.env);
    if (!wa) return c.json({ error: "not_configured" }, 503);
    try {
      await wa.setIceBreakers(settings.items.map((i) => i.text));
    } catch (e) {
      return c.json({ error: "whatsapp_error", message: e instanceof Error ? e.message : String(e) }, 502);
    }
    const by = c.get("user").email;
    const now = new Date().toISOString();
    await saveIceBreakers(db, settings, by, now);
    await insertEventStmt(db, { type: "whatsapp.icebreakers_updated", channel: "whatsapp", contactId: null, data: { by, count: settings.items.length }, occurredAt: now }).run();
    return c.json({ ok: true, settings });
  });

  app.get("/contacts/:id", async (c) => {
    const rows = await c.env.DB.prepare(
      `SELECT ${THREAD_COLUMNS} FROM wa_threads t LEFT JOIN contacts c ON c.id = t.contact_id WHERE t.contact_id = ? ORDER BY t.last_message_at DESC LIMIT 10`,
    )
      .bind(c.req.param("id"))
      .all<ThreadRow>();
    return c.json({ threads: rows.results.map(withWindow) });
  });

  return app;
}
