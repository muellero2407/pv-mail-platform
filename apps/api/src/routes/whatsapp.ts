/**
 * WhatsApp-Postfach (Phase 7, Etappe 1). Lesen: alle mit „Ansehen“; antworten/zuordnen: contacts.edit.
 *  GET  /status                 Einrichtung (welche Angaben fehlen), Zähler
 *  POST /status/test            Verbindung prüfen (Vorlagenliste lesen) – ändert nichts
 *  PUT  /settings               {messagingAccountId} Messaging-Konto für den Versand (Recht settings)
 *  GET  /icebreakers           Eisbrecher (Einstellungen + Stand bei Meta)
 *  PUT  /icebreakers           {items, afterHoursNote} → an Meta übertragen und speichern (Recht settings)
 *  POST /status/subscribe       {confirm:true} App beim WhatsApp-Konto für Webhooks anmelden (Recht settings)
 *  GET  /threads?filter=open|done|unread|mine|unassigned|all&q=   (liefert auch team = zuweisbare Personen)
 *  GET  /threads/:id            Verlauf (setzt „ungelesen“ zurück, meldet „gelesen“ an WhatsApp)
 *  POST /threads/:id/reply      {text} – nur im 24-Stunden-Fenster
 *  PUT  /threads/:id            {contactId?|null, status?, assignedTo?|null} (Zuweisung → E-Mail an die Person, außer an sich selbst und wenn abbestellt)
 *  GET  /contacts/:id           Gespräche eines Kontakts (Kontaktfenster)
 *  POST /threads/:id/crm-note   {messageIds?|since?, dealId?, confirm:true} Nachrichten als Notiz nach Photovate, mit dealId
 *                               zusätzlich die Dateien als Dokument „Bilder“ ans Photovate-Projekt (Schalter unter Einstellungen → Photovate)
 *  GET  /threads/:id/files.zip  alle gespeicherten Dateien des Gesprächs als ZIP (Dateinamen wie beim Einzel-Download)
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
import { loadTeam, notifyAssigned } from "../whatsapp/assign.js";
import { loadUserPrefs } from "../auth/user-prefs.js";
import { createMailProvider } from "../mail/factory.js";
import { WA_MEDIA_MIME, WA_MEDIA_STATUS_LABEL, normalizeWaMediaSettings, parseRegistration, waDownloadName, type WaMediaStatus } from "@pv/shared";
import { loadWaMediaSettings, saveWaMediaSettings } from "../whatsapp/media.js";
import { registerWhatsAppConsentRoutes } from "./whatsapp-consent.js";
import { MAX_PDF_BYTES, pdfTextItems, processRegistration } from "../mastr/registration.js";
import { createPhotovateWriter } from "../crm/photovate-write.js";
import { photovateConfigured } from "../crm/run.js";
import { loadCrmWriteSettings, noteTarget } from "../crm/writes.js";
import { transferWaMessages } from "../whatsapp/crm-note.js";
import { WA_DOC_TYPE, loadContactDeals, transferWaFiles } from "../whatsapp/crm-files.js";
import { zipStream } from "../lib/zip.js";
import { WhatsAppClient, WhatsAppError, loadWhatsAppSettings, normalizeMessagingAccountId, saveWhatsAppSettings, whatsAppConfig } from "../whatsapp/client.js";

const THREAD_COLUMNS = `t.id, t.wa_phone, t.profile_name, t.contact_id, t.contact_manual, t.last_inbound_at, t.last_message_at, t.last_preview,
  t.unread, t.status, t.created_at, t.topic, t.assigned_to, t.assigned_at, t.assigned_by,
  t.consent_status, t.consent_at, t.consent_method, t.consent_source, t.consent_by,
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
      media: {
        bucket: !!env.WA_MEDIA,
        settings: await loadWaMediaSettings(env.DB),
        ...((await env.DB.prepare(
          `SELECT COUNT(*) AS files, coalesce(SUM(media_size), 0) AS bytes FROM wa_messages INDEXED BY idx_wa_messages_media_stored WHERE media_status = 'stored'`,
        ).first<{ files: number; bytes: number }>()) ?? { files: 0, bytes: 0 }),
      },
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
    else if (filter === "mine") {
      where.push(`t.assigned_to = ? AND t.status = 'open'`);
      binds.push(c.get("user").email.toLowerCase());
    } else if (filter === "unassigned") where.push(`t.assigned_to IS NULL AND t.status = 'open'`);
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
    const me = c.get("user").email.toLowerCase();
    const [team, mine] = await Promise.all([
      loadTeam(c.env.DB, me),
      c.env.DB.prepare(`SELECT COUNT(*) AS n FROM wa_threads WHERE assigned_to = ? AND status = 'open'`).bind(me).first<{ n: number }>(),
    ]);
    return c.json({ threads: rows.results.map(withWindow), configured: !!whatsAppConfig(c.env), team, me, mineOpen: mine?.n ?? 0 });
  });

  app.put("/media-settings", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const settings = normalizeWaMediaSettings(body);
    await saveWaMediaSettings(c.env.DB, settings, new Date().toISOString());
    await insertEventStmt(c.env.DB, { type: "whatsapp.media_settings_updated", data: { by: c.get("user").email, retentionDays: settings.retentionDays } }).run();
    return c.json({ ok: true, settings });
  });

  /**
   * Datei einer Nachricht ausliefern (nur angemeldet, über Cloudflare Access). Bilder/Videos/Audio/PDF zum Ansehen,
   * andere Dokumente nur als Download. nosniff + CSP gegen ausführbare Inhalte; Range für Videos/Audio.
   */
  app.get("/media/:messageId", async (c) => {
    const bucket = c.env.WA_MEDIA;
    if (!bucket) return c.json({ error: "no_bucket" }, 503);
    const row = await c.env.DB.prepare(
      `SELECT m.media_key, m.media_mime, m.media_filename, m.created_at, t.wa_phone, t.profile_name,
              trim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')) AS contact_name, c.company
       FROM wa_messages m JOIN wa_threads t ON t.id = m.thread_id LEFT JOIN contacts c ON c.id = t.contact_id
       WHERE m.id = ? AND m.media_status = 'stored'`,
    )
      .bind(c.req.param("messageId"))
      .first<{
        media_key: string | null;
        media_mime: string | null;
        media_filename: string | null;
        created_at: string;
        wa_phone: string | null;
        profile_name: string | null;
        contact_name: string | null;
        company: string | null;
      }>();
    const info = row?.media_mime ? WA_MEDIA_MIME[row.media_mime] : undefined;
    if (!row?.media_key || !info) return c.json({ error: "not_found" }, 404);
    const range = c.req.header("range");
    const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
    let r2Range: R2Range | undefined;
    if (m && (m[1] || m[2])) r2Range = m[1] ? { offset: Number(m[1]), ...(m[2] ? { length: Number(m[2]) - Number(m[1]) + 1 } : {}) } : { suffix: Number(m[2]) };
    const obj = await bucket.get(row.media_key, r2Range ? { range: r2Range } : undefined);
    if (!obj) return c.json({ error: "not_found" }, 404);
    const inline = info.kind !== "document" || row.media_mime === "application/pdf";
    const download = c.req.query("download") === "1";
    const name = waDownloadName({
      name: row.contact_name || row.company || row.profile_name,
      phone: row.wa_phone,
      at: row.created_at,
      kind: info.kind,
      ext: info.ext,
      originalName: row.media_filename,
    });
    const headers = new Headers({
      "content-type": row.media_mime!,
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=3600",
      "accept-ranges": "bytes",
      "content-disposition": `${inline && !download ? "inline" : "attachment"}; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    });
    // PDF braucht den eingebauten Betrachter des Browsers; alles andere ohne Skripte.
    if (row.media_mime !== "application/pdf") headers.set("content-security-policy", "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
    if (r2Range && "range" in obj && obj.range) {
      const rr = obj.range as { offset?: number; length?: number };
      const offset = rr.offset ?? 0;
      const length = rr.length ?? obj.size - offset;
      headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${obj.size}`);
      headers.set("content-length", String(length));
      return new Response(obj.body, { status: 206, headers });
    }
    headers.set("content-length", String(obj.size));
    return new Response(obj.body, { status: 200, headers });
  });

  /** PDF aus dem Gespräch als Registrierungsbestätigung (MaStR) einlesen – zugeordnet zum Kontakt des Gesprächs. */
  app.post("/threads/:id/messages/:mid/registration", async (c) => {
    const bucket = c.env.WA_MEDIA;
    if (!bucket) return c.json({ error: "no_bucket" }, 503);
    const db = c.env.DB;
    const row = await db
      .prepare(
        `SELECT m.media_key, m.media_mime, t.contact_id FROM wa_messages m JOIN wa_threads t ON t.id = m.thread_id
         WHERE m.id = ? AND m.thread_id = ? AND m.media_status = 'stored'`,
      )
      .bind(c.req.param("mid"), c.req.param("id"))
      .first<{ media_key: string | null; media_mime: string | null; contact_id: string | null }>();
    if (!row?.media_key) return c.json({ error: "not_found" }, 404);
    if (row.media_mime !== "application/pdf") return c.json({ error: "not_pdf" }, 400);
    const obj = await bucket.get(row.media_key);
    if (!obj) return c.json({ error: "not_found" }, 404);
    const bytes = new Uint8Array(await obj.arrayBuffer());
    if (bytes.length > MAX_PDF_BYTES) return c.json({ error: "too_large" }, 413);
    let reg;
    try {
      reg = parseRegistration(await pdfTextItems(bytes));
    } catch {
      return c.json({ error: "pdf_unreadable" }, 400);
    }
    if (!reg) return c.json({ error: "not_registration" }, 400);
    const r = await processRegistration(db, c.env.ASSETS, reg, {
      by: c.get("user").email,
      source: "whatsapp",
      ...(row.contact_id ? { contactId: row.contact_id, reason: "whatsapp" } : {}),
    });
    return c.json(r);
  });

  app.get("/threads/:id", async (c) => {
    const id = c.req.param("id");
    const db = c.env.DB;
    const thread = await db.prepare(`SELECT ${THREAD_COLUMNS} FROM wa_threads t LEFT JOIN contacts c ON c.id = t.contact_id WHERE t.id = ?`).bind(id).first<ThreadRow>();
    if (!thread) return c.json({ error: "not_found" }, 404);
    const msgs = await db
      .prepare(
        `SELECT m.id, m.direction, m.wamid, m.type, m.body, m.status, m.error_code, m.error_title, m.sent_by, m.created_at, m.status_at,
                m.media_mime, m.media_filename, m.media_size, m.media_status, m.template_name,
                w.status AS crm_status, w.done_at AS crm_done_at, m.crm_doc_status, m.crm_doc_error
         FROM wa_messages m LEFT JOIN crm_writes w ON w.id = m.crm_write_id
         WHERE m.thread_id = ? ORDER BY m.created_at DESC LIMIT 300`,
      )
      .bind(id)
      .all<{ direction: string; wamid: string | null; status: string; error_code: number | null; media_status: string | null; media_mime: string | null }>();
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
      messages: msgs.results.reverse().map((m) => ({
        ...m,
        errorHint: m.error_code ? WA_ERROR_HINT[m.error_code] ?? null : null,
        mediaKind: m.media_mime ? (WA_MEDIA_MIME[m.media_mime]?.kind ?? null) : null,
        mediaNote: m.media_status && m.media_status !== "stored" ? (WA_MEDIA_STATUS_LABEL[m.media_status as WaMediaStatus] ?? null) : null,
      })),
      mediaBucket: !!c.env.WA_MEDIA,
      configured: !!whatsAppConfig(c.env),
      canDelete: c.get("account").permissions.includes("delete"),
      crm: {
        enabled: (await loadCrmWriteSettings(db)).whatsapp.enabled,
        configured: !!deps.crmFetch || photovateConfigured(c.env),
        target: !!(await noteTarget(db, (thread.contact_id as string | null) ?? null)),
        deals: await loadContactDeals(db, (thread.contact_id as string | null) ?? null),
        docType: WA_DOC_TYPE,
      },
    });
  });

  // ---------------------------------------------------------------- Nach Photovate (Notiz) und Dateien als ZIP

  app.post("/threads/:id/crm-note", async (c) => {
    if (!deps.crmFetch && !photovateConfigured(c.env)) return c.json({ error: "not_configured" }, 503);
    const body = (await c.req.json().catch(() => ({}))) as { messageIds?: unknown; since?: unknown; dealId?: unknown; confirm?: unknown };
    if (body.confirm !== true) return c.json({ error: "confirm_required" }, 400);
    const messageIds = Array.isArray(body.messageIds) ? body.messageIds.filter((x): x is string => typeof x === "string" && /^[0-9A-Za-z]{10,40}$/.test(x)) : undefined;
    const since = typeof body.since === "string" && !Number.isNaN(Date.parse(body.since)) ? new Date(body.since).toISOString() : null;
    if (!messageIds && !since) return c.json({ error: "selection_required" }, 400);
    const dealId = typeof body.dealId === "string" && body.dealId ? body.dealId : null;
    const threadId = c.req.param("id");
    const by = c.get("user").email;
    const writer = () => createPhotovateWriter(c.env, deps.crmFetch);
    const selection = messageIds ? { messageIds } : { since };

    // Erst die Dateien (ans Projekt), damit die Notiz den Ablageort nennen kann.
    let files: Awaited<ReturnType<typeof transferWaFiles>> | null = null;
    if (dealId) {
      try {
        files = await transferWaFiles(c.env, writer, { threadId, ...selection, dealId, by });
      } catch (e) {
        return c.json({ error: "files_failed", message: e instanceof Error ? e.message.slice(0, 300) : "" }, 502);
      }
      if ("error" in files) return c.json({ error: files.error }, files.error === "not_found" ? 404 : files.error === "disabled" ? 409 : files.error === "no_bucket" ? 503 : 400);
    }
    const r = await transferWaMessages(c.env, writer, { threadId, ...selection, by });
    const filesOut =
      files && !("error" in files)
        ? { done: files.done, failed: files.failed, skipped: files.skipped, remaining: files.remaining, deal: files.deal }
        : null;
    if ("error" in r) {
      // Notiz gab es schon, aber Dateien wurden (neu) abgelegt → kein Fehler.
      if (r.error === "nothing_new" && filesOut && (filesOut.done || filesOut.failed.length)) {
        return c.json({ ok: !filesOut.failed.length, messages: 0, skipped: 0, writes: [], files: filesOut });
      }
      return c.json({ error: r.error, files: filesOut }, r.error === "not_found" ? 404 : r.error === "disabled" ? 409 : 400);
    }
    return c.json({
      ok: r.writes.every((w) => w.status === "done") && !(filesOut?.failed.length),
      messages: r.messages,
      skipped: r.skipped,
      writes: r.writes.map((w) => ({ id: w.id, status: w.status, last_error: w.last_error })),
      files: filesOut,
    });
  });

  app.get("/threads/:id/files.zip", async (c) => {
    const bucket = c.env.WA_MEDIA;
    if (!bucket) return c.json({ error: "no_bucket" }, 503);
    const db = c.env.DB;
    const t = await db
      .prepare(
        `SELECT t.id, t.wa_phone, t.profile_name, trim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')) AS contact_name, c.company
         FROM wa_threads t LEFT JOIN contacts c ON c.id = t.contact_id WHERE t.id = ?`,
      )
      .bind(c.req.param("id"))
      .first<{ id: string; wa_phone: string | null; profile_name: string | null; contact_name: string | null; company: string | null }>();
    if (!t) return c.json({ error: "not_found" }, 404);
    const files = await db
      .prepare(`SELECT id, media_key, media_mime, media_filename, created_at FROM wa_messages WHERE thread_id = ? AND media_status = 'stored' AND media_key IS NOT NULL ORDER BY created_at, id LIMIT 500`)
      .bind(t.id)
      .all<{ id: string; media_key: string; media_mime: string; media_filename: string | null; created_at: string }>();
    if (!files.results.length) return c.json({ error: "no_files" }, 404);
    const person = t.contact_name || t.company || t.profile_name;
    const used = new Set<string>();
    const entries = files.results.flatMap((f) => {
      const info = WA_MEDIA_MIME[f.media_mime];
      if (!info) return [];
      let name = waDownloadName({ name: person, phone: t.wa_phone, at: f.created_at, kind: info.kind, ext: info.ext, originalName: f.media_filename });
      // Gleicher Name (z. B. zwei Bilder in derselben Minute) → Nummer anhängen.
      const base = name.replace(/\.[^.]+$/, "");
      for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}_${n}.${info.ext}`;
      used.add(name.toLowerCase());
      return [{ name, date: new Date(f.created_at), open: async () => (await bucket.get(f.media_key))?.body ?? null }];
    });
    const zipName = waDownloadName({ name: person, phone: t.wa_phone, at: new Date().toISOString(), kind: "document", ext: "zip", originalName: "WhatsApp-Dateien" });
    await insertEventStmt(db, { type: "whatsapp.files_downloaded", data: { threadId: t.id, files: entries.length, by: c.get("user").email } }).run();
    return new Response(zipStream(entries), {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${zipName}"; filename*=UTF-8''${encodeURIComponent(zipName)}`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  });

  // ---------------------------------------------------------------- Löschen (nur Administratoren, Recht settings)
  // Löscht nur im Cockpit (samt Dateien im privaten Speicher). Beim Kunden bleibt der Chat erhalten;
  // Sperrliste und Einwilligungsverlauf am Kontakt (consents) bleiben als Nachweis bestehen.

  app.delete("/threads/:id/messages/:mid", async (c) => {
    const db = c.env.DB;
    const threadId = c.req.param("id");
    const m = await db
      .prepare(`SELECT id, media_key FROM wa_messages WHERE id = ? AND thread_id = ?`)
      .bind(c.req.param("mid"), threadId)
      .first<{ id: string; media_key: string | null }>();
    if (!m) return c.json({ error: "not_found" }, 404);
    if (m.media_key && c.env.WA_MEDIA) await c.env.WA_MEDIA.delete(m.media_key);
    const last = await db
      .prepare(`SELECT body, created_at FROM wa_messages WHERE thread_id = ? AND id <> ? ORDER BY created_at DESC LIMIT 1`)
      .bind(threadId, m.id)
      .first<{ body: string | null; created_at: string }>();
    await db.batch([
      db.prepare(`DELETE FROM wa_messages WHERE id = ?`).bind(m.id),
      db
        .prepare(`UPDATE wa_threads SET last_message_at = ?, last_preview = ?, updated_at = ? WHERE id = ?`)
        .bind(last?.created_at ?? null, last?.body ? last.body.slice(0, 120) : null, new Date().toISOString(), threadId),
      insertEventStmt(db, { type: "whatsapp.deleted", data: { threadId, messages: 1, by: c.get("user").email } }),
    ]);
    return c.json({ ok: true });
  });

  app.delete("/threads/:id", async (c) => {
    const db = c.env.DB;
    const threadId = c.req.param("id");
    const t = await db.prepare(`SELECT id, contact_id FROM wa_threads WHERE id = ?`).bind(threadId).first<{ id: string; contact_id: string | null }>();
    if (!t) return c.json({ error: "not_found" }, 404);
    const files = await db
      .prepare(`SELECT media_key FROM wa_messages WHERE thread_id = ? AND media_key IS NOT NULL`)
      .bind(threadId)
      .all<{ media_key: string }>();
    const keys = files.results.map((f) => f.media_key);
    if (keys.length && c.env.WA_MEDIA) for (let i = 0; i < keys.length; i += 1000) await c.env.WA_MEDIA.delete(keys.slice(i, i + 1000));
    const count = await db.prepare(`SELECT count(*) AS n FROM wa_messages WHERE thread_id = ?`).bind(threadId).first<{ n: number }>();
    await db.batch([
      // Nachrichten fallen per ON DELETE CASCADE weg, Einwilligungsanfragen behalten ihren Eintrag ohne Gespräch.
      db.prepare(`DELETE FROM wa_threads WHERE id = ?`).bind(threadId),
      insertEventStmt(db, { type: "whatsapp.deleted", contactId: t.contact_id, data: { threadId, messages: count?.n ?? 0, files: keys.length, by: c.get("user").email, thread: true } }),
    ]);
    return c.json({ ok: true, messages: count?.n ?? 0, files: keys.length });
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
    const body = (await c.req.json().catch(() => ({}))) as { contactId?: unknown; status?: unknown; assignedTo?: unknown };
    const thread = await db
      .prepare(
        `SELECT t.id, t.assigned_to, t.wa_phone, t.profile_name, t.last_preview, c.first_name, c.last_name, c.company
         FROM wa_threads t LEFT JOIN contacts c ON c.id = t.contact_id WHERE t.id = ?`,
      )
      .bind(id)
      .first<{ id: string; assigned_to: string | null; wa_phone: string | null; profile_name: string | null; last_preview: string | null; first_name: string | null; last_name: string | null; company: string | null }>();
    if (!thread) return c.json({ error: "not_found" }, 404);
    const now = new Date().toISOString();
    if (body.assignedTo !== undefined) {
      const me = c.get("user").email.toLowerCase();
      const to = body.assignedTo === null || body.assignedTo === "" ? null : typeof body.assignedTo === "string" ? body.assignedTo.trim().toLowerCase() : undefined;
      if (to === undefined) return c.json({ error: "invalid_assignee" }, 400);
      const team = await loadTeam(db, me);
      if (to && !team.some((m) => m.email.toLowerCase() === to)) return c.json({ error: "invalid_assignee" }, 400);
      if (to !== thread.assigned_to) {
        await db
          .prepare(`UPDATE wa_threads SET assigned_to = ?, assigned_at = ?, assigned_by = ?, updated_at = ? WHERE id = ?`)
          .bind(to, to ? now : null, to ? me : null, now, id)
          .run();
        await insertEventStmt(db, { type: "whatsapp.assigned", data: { threadId: id, to, by: me } }).run();
        if (to && to !== me && (await loadUserPrefs(db, to)).waAssignedMail) {
          const by = team.find((m) => m.email.toLowerCase() === me) ?? { email: me, name: null };
          const name = [thread.first_name, thread.last_name].filter(Boolean).join(" ") || thread.company || thread.profile_name || thread.wa_phone || "Unbekannt";
          const link = `${new URL(c.req.url).origin}/#/whatsapp/${id}`;
          await notifyAssigned(c.env, (deps.mailProvider ?? createMailProvider)(c.env), { to, by, name, phone: thread.wa_phone, preview: thread.last_preview, link });
        }
      }
    }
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

  registerWhatsAppConsentRoutes(app, client);

  app.get("/contacts/:id", async (c) => {
    const rows = await c.env.DB.prepare(
      `SELECT ${THREAD_COLUMNS} FROM wa_threads t LEFT JOIN contacts c ON c.id = t.contact_id WHERE t.contact_id = ? ORDER BY t.last_message_at DESC LIMIT 10`,
    )
      .bind(c.req.param("id"))
      .all<ThreadRow>();
    const files = await c.env.DB.prepare(
      `SELECT m.id, m.thread_id, m.type, m.body, m.media_mime, m.media_filename, m.media_size, m.created_at
       FROM wa_messages m JOIN wa_threads t ON t.id = m.thread_id
       WHERE t.contact_id = ? AND m.media_status = 'stored' ORDER BY m.created_at DESC LIMIT 30`,
    )
      .bind(c.req.param("id"))
      .all<{ media_mime: string | null }>();
    const consentHistory = await c.env.DB.prepare(
      `SELECT action, method, source, consent_text, occurred_at, details FROM consents
       WHERE contact_id = ? AND channel = 'whatsapp' ORDER BY occurred_at DESC LIMIT 20`,
    )
      .bind(c.req.param("id"))
      .all();
    const contactPhone = await c.env.DB.prepare(`SELECT phone FROM contacts WHERE id = ?`).bind(c.req.param("id")).first<{ phone: string | null }>();
    return c.json({
      consentHistory: consentHistory.results,
      phone: contactPhone?.phone ?? null,
      threads: rows.results.map(withWindow),
      files: files.results.map((f) => ({ ...f, mediaKind: f.media_mime ? (WA_MEDIA_MIME[f.media_mime]?.kind ?? null) : null })),
    });
  });

  return app;
}
