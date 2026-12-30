import { Hono } from "hono";
import { loadBrand } from "../brand/settings.js";
import { loadBackupState } from "../backup/auto.js";
import { loadTodos } from "../workspace/todos.js";
import { whatsAppConfig } from "../whatsapp/client.js";
import { loadAttributionSettings } from "../tracking/attribution.js";
import { loadSurveySettings } from "../survey/store.js";
import { loadWebVisitSettings } from "../web/visits.js";
import type { AppEnv } from "../types.js";

const DAY = 86_400_000;
const SETUP_DONE_KEY = "setup_done";

/**
 * Arbeitsplatz: „Heute zu tun“ auf der Startseite, Einrichtungs-Übersicht (Ampel) und Schnellsuche.
 * Liefert nur Zählungen, Namen von Newslettern/Automationen/Zielgruppen und – in der Suche – Kontaktnamen.
 */
export function workspaceRoutes() {
  const app = new Hono<AppEnv>();

  // ---------- Heute zu tun ----------
  app.get("/todos", async (c) => c.json(await loadTodos(c.env.DB, c.req.query("leadsSince") ?? "")));

  // ---------- Startseite: Kacheln WhatsApp + neueste Anfragen ----------
  app.get("/start", async (c) => {
    const db = c.env.DB;
    const me = c.get("user").email.toLowerCase();
    const raw = c.req.query("leadsSince") ?? "";
    const since = raw && !Number.isNaN(Date.parse(raw)) ? new Date(raw).toISOString() : new Date(Date.now() - 7 * DAY).toISOString();
    const [leads, leadsNew, threads, waCounts, automations] = await db.batch([
      db.prepare(
        `SELECT l.id, l.source, l.form_name, l.received_at, l.contact_data, l.contact_id, l.status,
                c.first_name, c.last_name, c.company, c.postal_code, c.city
         FROM leads l INDEXED BY idx_leads_received LEFT JOIN contacts c ON c.id = l.contact_id
         WHERE l.received_at > '' AND l.is_test = 0 AND l.status <> 'duplicate'
         ORDER BY l.received_at DESC LIMIT 6`,
      ),
      db
        .prepare(`SELECT COUNT(*) AS n FROM leads INDEXED BY idx_leads_received WHERE received_at > ? AND is_test = 0 AND status <> 'duplicate'`)
        .bind(since),
      db.prepare(
        `SELECT t.id, t.profile_name, t.wa_phone, t.last_preview, t.last_message_at, t.unread, t.assigned_to, t.topic,
                c.first_name, c.last_name, c.company
         FROM wa_threads t INDEXED BY idx_wa_threads_last LEFT JOIN contacts c ON c.id = t.contact_id
         WHERE t.last_message_at > '' AND t.status = 'open' ORDER BY t.last_message_at DESC LIMIT 5`,
      ),
      db
        .prepare(
          `SELECT COUNT(*) AS open, coalesce(SUM(unread > 0), 0) AS unread, coalesce(SUM(assigned_to = ?), 0) AS mine
           FROM wa_threads WHERE status = 'open'`,
        )
        .bind(me),
      db.prepare(`SELECT COUNT(*) AS n FROM automations WHERE status = 'active'`),
    ]);
    const name = (r: Record<string, unknown>, cd: Record<string, unknown>) =>
      [cd.first_name ?? r.first_name, cd.last_name ?? r.last_name].filter(Boolean).join(" ") || String(cd.company ?? r.company ?? "") || "";
    const parse = (v: unknown): Record<string, unknown> => {
      try {
        return typeof v === "string" && v ? (JSON.parse(v) as Record<string, unknown>) : {};
      } catch {
        return {};
      }
    };
    const wa = (waCounts?.results[0] ?? {}) as { open?: number; unread?: number; mine?: number };
    // Unsichtbare Bereiche liefern auch auf der Startseite keine Daten.
    const perms = c.get("account").permissions;
    const seeLeads = perms.includes("leads:view");
    const seeWa = perms.includes("whatsapp:view");
    return c.json({
      leads: ((seeLeads ? leads?.results ?? [] : []) as Record<string, unknown>[]).map((r) => {
        const cd = parse(r.contact_data);
        return {
          id: r.id,
          source: r.source,
          formName: r.form_name,
          receivedAt: r.received_at,
          contactId: r.contact_id,
          name: name(r, cd),
          place: [cd.postal_code ?? r.postal_code, cd.city ?? r.city].filter(Boolean).join(" "),
          isNew: String(r.received_at) > since,
        };
      }),
      leadsNew: seeLeads ? Number((leadsNew?.results[0] as { n?: number } | undefined)?.n ?? 0) : 0,
      whatsapp: {
        configured: seeWa && !!whatsAppConfig(c.env),
        open: seeWa ? Number(wa.open ?? 0) : 0,
        unread: seeWa ? Number(wa.unread ?? 0) : 0,
        mine: seeWa ? Number(wa.mine ?? 0) : 0,
        threads: ((seeWa ? threads?.results ?? [] : []) as Record<string, unknown>[]).map((t) => ({
          id: t.id,
          name: name(t, {}) || t.profile_name || t.wa_phone || "Unbekannt",
          preview: t.last_preview,
          lastMessageAt: t.last_message_at,
          unread: Number(t.unread ?? 0),
          assignedTo: t.assigned_to,
          mine: t.assigned_to === me,
          topic: t.topic,
        })),
      },
      automationsActive: Number((automations?.results[0] as { n?: number } | undefined)?.n ?? 0),
    });
  });

  // ---------- Einrichtung (Ampel) ----------
  app.get("/setup", async (c) => {
    return c.json({ items: await setupItems(c.env), done: await loadSetupDone(c.env.DB) });
  });

  app.put("/setup/:id", async (c) => {
    const id = c.req.param("id");
    if (!MANUAL_SETUP.has(id)) return c.json({ error: "unknown_item" }, 400);
    let body: { done?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_json" }, 400);
    }
    if (typeof body.done !== "boolean") return c.json({ error: "invalid_done" }, 400);
    const done = await loadSetupDone(c.env.DB);
    if (body.done) done[id] = { at: new Date().toISOString(), by: c.get("user").email };
    else delete done[id];
    await c.env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
      .bind(SETUP_DONE_KEY, JSON.stringify(done), new Date().toISOString(), c.get("user").email)
      .run();
    return c.json({ items: await setupItems(c.env), done });
  });

  // ---------- Schnellsuche ----------
  app.get("/search", async (c) => {
    const q = (c.req.query("q") ?? "").trim().toLowerCase().slice(0, 80);
    if (q.length < 2) return c.json({ contacts: [], campaigns: [], automations: [], segments: [] });
    const db = c.env.DB;
    const digits = q.replace(/[^\d]/g, "");
    // instr() statt LIKE: D1 begrenzt LIKE-Muster auf 50 Bytes.
    const [contacts, campaigns, automations, segments] = await db.batch([
      db
        .prepare(
          `SELECT id, first_name, last_name, company, email, postal_code, city, status FROM contacts
           WHERE crm_deleted_at IS NULL AND (
             instr(lower(coalesce(first_name, '') || ' ' || coalesce(last_name, '')), ?1) > 0
             OR instr(lower(coalesce(last_name, '') || ' ' || coalesce(first_name, '')), ?1) > 0
             OR instr(lower(coalesce(company, '')), ?1) > 0
             OR instr(coalesce(email, ''), ?1) > 0
             OR (length(?2) >= 4 AND instr(coalesce(phone, ''), ?2) > 0)
             OR coalesce(postal_code, '') = ?1
           )
           ORDER BY last_name, first_name LIMIT 8`,
        )
        .bind(q, digits),
      db
        .prepare(
          `SELECT id, name, status, subject FROM campaigns
           WHERE automation_id IS NULL AND channel = 'email' AND (instr(lower(name), ?1) > 0 OR instr(lower(coalesce(subject, '')), ?1) > 0)
           ORDER BY updated_at DESC LIMIT 6`,
        )
        .bind(q),
      db
        .prepare(`SELECT id, name, status FROM automations WHERE status <> 'archived' AND instr(lower(name), ?1) > 0 ORDER BY updated_at DESC LIMIT 5`)
        .bind(q),
      db.prepare(`SELECT id, name FROM segments WHERE instr(lower(name), ?1) > 0 ORDER BY name LIMIT 5`).bind(q),
    ]);
    const perms = c.get("account").permissions;
    return c.json({
      contacts: perms.includes("contacts:view") ? (contacts?.results ?? []) : [],
      campaigns: perms.includes("newsletter:view") ? (campaigns?.results ?? []) : [],
      automations: perms.includes("automations:view") ? (automations?.results ?? []) : [],
      segments: perms.includes("segments:view") ? (segments?.results ?? []) : [],
    });
  });

  return app;
}

export type SetupState = "ok" | "wait" | "missing" | "manual";
export interface SetupItem {
  id: string;
  title: string;
  state: SetupState;
  detail: string;
  /** Bereich unter Einstellungen, in dem die Anleitung steht. */
  section: string;
  /** Kann von Hand als erledigt markiert werden (nicht automatisch prüfbar). */
  manual?: boolean;
  /** Wichtig für den Betrieb (sonst „optional“). */
  essential?: boolean;
}

/** Schritte, die das Cockpit nicht selbst prüfen kann (z. B. Einstellungen auf der Website). */
const MANUAL_SETUP = new Set(["ad_click", "meta_leads"]);

async function loadSetupDone(db: D1Database): Promise<Record<string, { at: string; by: string }>> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(SETUP_DONE_KEY).first<{ value: string }>();
  if (!row) return {};
  try {
    const v = JSON.parse(row.value) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, { at: string; by: string }>) : {};
  } catch {
    return {};
  }
}

async function setupItems(env: AppEnv["Bindings"]): Promise<SetupItem[]> {
  const db = env.DB;
  const [counts, lastSync, brand, attribution, survey, webVisits, backup, done] = await Promise.all([
    db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM admin_users WHERE active = 1) AS users,
           (SELECT COUNT(*) FROM ad_accounts WHERE platform = 'google_ads' AND active = 1) AS google,
           (SELECT COUNT(*) FROM ad_accounts WHERE platform = 'meta' AND active = 1) AS meta,
           (SELECT COUNT(*) FROM leads WHERE source = 'meta_ads' AND is_test = 0) AS meta_leads,
           (SELECT COUNT(*) FROM leads WHERE received_at >= ? AND json_extract(raw_payload, '$.trackingStored') = 1) AS stored_clicks`,
      )
      .bind(new Date(Date.now() - 60 * DAY).toISOString())
      .first<{ users: number; google: number; meta: number; meta_leads: number; stored_clicks: number }>(),
    db
      .prepare(`SELECT status FROM sync_log WHERE system = 'photovate' AND status <> 'running' ORDER BY started_at DESC LIMIT 1`)
      .first<{ status: string }>(),
    loadBrand(db, env.PUBLIC_BASE_URL),
    loadAttributionSettings(db),
    loadSurveySettings(db),
    loadWebVisitSettings(db),
    loadBackupState(db),
    loadSetupDone(db),
  ]);
  const ct = counts ?? { users: 0, google: 0, meta: 0, meta_leads: 0, stored_clicks: 0 };
  const manual = (id: string, auto: boolean, okText: string, openText: string): Pick<SetupItem, "state" | "detail"> =>
    auto ? { state: "ok", detail: okText } : done[id] ? { state: "ok", detail: `Als erledigt markiert am ${new Date(done[id]!.at).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" })}` } : { state: "manual", detail: openText };

  const items: SetupItem[] = [
    {
      id: "mail",
      title: "Mailversand (Amazon SES)",
      section: "system",
      essential: true,
      ...(env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY
        ? { state: "ok" as const, detail: "Zugangsschlüssel hinterlegt" }
        : { state: "missing" as const, detail: "AWS-Zugangsschlüssel fehlen im Worker" }),
    },
    {
      id: "users",
      title: "Benutzer und Rollen",
      section: "benutzer",
      essential: true,
      ...(ct.users > 0
        ? { state: "ok" as const, detail: `${ct.users} Benutzer eingetragen` }
        : { state: "missing" as const, detail: "Noch niemand eingetragen – alle mit Zugang haben volle Rechte" }),
    },
    {
      id: "brand_address",
      title: "Anschrift in der Markenvorlage",
      section: "marke",
      essential: true,
      ...(/\[Anschrift/i.test(brand.footer)
        ? { state: "missing" as const, detail: "Fußzeile enthält noch „[Anschrift ergänzen]“ – Versand wird blockiert" }
        : { state: "ok" as const, detail: "Fußzeile mit Anschrift" }),
    },
    {
      id: "photovate",
      title: "Photovate-Verbindung",
      section: "photovate",
      essential: true,
      ...(!env.PHOTOVATE_API_TOKEN
        ? { state: "missing" as const, detail: "API-Token fehlt" }
        : !lastSync
          ? { state: "wait" as const, detail: "Noch kein Abgleich gelaufen" }
          : lastSync.status === "success"
            ? { state: "ok" as const, detail: "Abgleich läuft" }
            : { state: "missing" as const, detail: "Letzter Abgleich mit Fehlern" }),
    },
    {
      id: "backup",
      title: "Automatische Datensicherung",
      section: "system",
      essential: true,
      ...(!env.BACKUPS
        ? { state: "missing" as const, detail: "Speicher für Sicherungen fehlt" }
        : !backup.enabled
          ? { state: "missing" as const, detail: "Ausgeschaltet" }
          : backup.lastError && (!backup.last || backup.lastError.at > backup.last.finishedAt)
            ? { state: "missing" as const, detail: `Letzte Sicherung fehlgeschlagen: ${backup.lastError.message}` }
            : backup.last
              ? { state: "ok" as const, detail: `Letzte Sicherung ${new Date(backup.last.finishedAt).toLocaleString("de-DE", { timeZone: "Europe/Berlin", dateStyle: "short", timeStyle: "short" })}` }
              : { state: "wait" as const, detail: "Erste Sicherung läuft heute Nacht" }),
    },
    {
      id: "lead_notify",
      title: "Benachrichtigung bei neuen Anfragen",
      section: "formulare",
      essential: true,
      ...(env.LEAD_NOTIFY_EMAIL
        ? { state: "ok" as const, detail: "Team-Mail an hinterlegte Adresse" }
        : { state: "missing" as const, detail: "Keine Adresse für Team-Mails hinterlegt" }),
    },
    {
      id: "turnstile",
      title: "Spamschutz der Formulare (Turnstile)",
      section: "formulare",
      essential: true,
      ...(env.TURNSTILE_SITE_KEY ? { state: "ok" as const, detail: "Eingerichtet" } : { state: "missing" as const, detail: "Site-Key fehlt" }),
    },
    {
      id: "attribution",
      title: "Was als Auftrag zählt",
      section: "auswertung",
      ...(attribution.orderStatusIds.length
        ? { state: "ok" as const, detail: `${attribution.orderStatusIds.length} Projektstatus gewählt` }
        : { state: "missing" as const, detail: "Ohne Auswahl zählen Newsletter und Werbung keine Aufträge" }),
    },
    {
      id: "google_ads",
      title: "Google Ads",
      section: "werbekonten",
      ...(env.GOOGLE_ADS_SERVICE_ACCOUNT && ct.google
        ? { state: "ok" as const, detail: "Werbekonto verbunden" }
        : { state: "missing" as const, detail: env.GOOGLE_ADS_SERVICE_ACCOUNT ? "Noch kein Werbekonto eingetragen" : "Dienstkonto fehlt" }),
    },
    {
      id: "meta_ads",
      title: "Meta-Werbekonto",
      section: "werbekonten",
      ...(env.META_ADS_ACCESS_TOKEN && ct.meta
        ? { state: "ok" as const, detail: "Werbekonto verbunden" }
        : { state: "missing" as const, detail: env.META_ADS_ACCESS_TOKEN ? "Noch kein Werbekonto eingetragen" : "Zugangsschlüssel fehlt" }),
    },
    {
      id: "meta_leads",
      title: "Meta Lead Ads (Facebook/Instagram-Formulare)",
      section: "formulare",
      manual: true,
      ...manual("meta_leads", ct.meta_leads > 0, "Anfragen kommen an", "Seiten-Token im öffentlichen Worker eintragen, dann Test-Lead senden"),
    },
    {
      id: "whatsapp",
      title: "WhatsApp-Zugang",
      section: "whatsapp",
      ...(env.WHATSAPP_ACCESS_TOKEN
        ? { state: "ok" as const, detail: "Zugangsschlüssel hinterlegt" }
        : { state: "wait" as const, detail: "Zugangsschlüssel noch nicht eingetragen (Freigabe bei Meta)" }),
    },
    {
      id: "ad_click",
      title: "Borlabs-Dienst „Werbe-Klick merken“",
      section: "formulare",
      manual: true,
      ...manual("ad_click", ct.stored_clicks > 0, "Gemerkte Werbe-Klicks kommen an", "Auf der Website noch einzurichten (Anleitung unter Formulare)"),
    },
    {
      id: "web_visits",
      title: "Website-Besuche bekannter Kontakte",
      section: "besuche",
      ...(webVisits.enabled ? { state: "ok" as const, detail: "Eingeschaltet" } : { state: "missing" as const, detail: "Ausgeschaltet" }),
    },
    {
      id: "review_link",
      title: "Link zur Google-Bewertung",
      section: "zufriedenheit",
      ...(survey.reviewUrl
        ? { state: "ok" as const, detail: "Hinterlegt" }
        : { state: "missing" as const, detail: "Nach der Zufriedenheitsumfrage wird noch nicht um eine Bewertung gebeten" }),
    },
    {
      id: "routing",
      title: "Fahrzeit-Berechnung",
      section: "regionen",
      ...(env.ORS_API_KEY ? { state: "ok" as const, detail: "Schlüssel hinterlegt" } : { state: "missing" as const, detail: "Ohne Schlüssel nur Luftlinie" }),
    },
  ];
  return items;
}
