import { Hono } from "hono";
import { loadBrand } from "../brand/settings.js";
import { loadBackupState } from "../backup/auto.js";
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
  app.get("/todos", async (c) => {
    const db = c.env.DB;
    const now = Date.now();
    const raw = c.req.query("leadsSince") ?? "";
    const leadsSince = raw && !Number.isNaN(Date.parse(raw)) ? new Date(raw).toISOString() : new Date(now - 7 * DAY).toISOString();
    const since7 = new Date(now - 7 * DAY).toISOString();
    const since14 = new Date(now - 14 * DAY).toISOString();
    const in3Days = new Date(now + 3 * DAY).toISOString();

    const [leads, wa, regs, plants, crm, conv, hot, detractors, scheduled, running, sync, ads] = await db.batch([
      db
        .prepare(
          `SELECT COUNT(*) AS n, MIN(received_at) AS oldest FROM leads
           WHERE is_test = 0 AND status <> 'duplicate' AND received_at > ?`,
        )
        .bind(leadsSince),
      db.prepare(`SELECT COUNT(*) AS n FROM wa_threads WHERE unread > 0 AND status = 'open'`),
      db.prepare(`SELECT COUNT(*) AS n FROM mastr_registrations WHERE status = 'review'`),
      db.prepare(`SELECT COUNT(DISTINCT contact_id) AS n FROM contact_plants WHERE status = 'suggested'`),
      db
        .prepare(
          `SELECT COUNT(*) AS n, MAX(last_error) AS err FROM crm_writes INDEXED BY idx_crm_writes_created
           WHERE created_at >= ? AND status = 'failed'`,
        )
        .bind(since14),
      db
        .prepare(`SELECT COUNT(*) AS n FROM ad_conversions INDEXED BY idx_ad_conversions_created WHERE created_at >= ? AND status = 'failed'`)
        .bind(since14),
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM contacts INDEXED BY idx_contacts_score_active
           WHERE (score <> 0 OR score_level <> 'cold') AND score_level = 'hot' AND score_hot_at >= ?`,
        )
        .bind(since7),
      db.prepare(`SELECT COUNT(*) AS n FROM survey_responses WHERE created_at >= ? AND category = 'detractor'`).bind(since14),
      db
        .prepare(
          `SELECT id, name, scheduled_at, recipients_total FROM campaigns
           WHERE status = 'scheduled' AND scheduled_at <= ? ORDER BY scheduled_at LIMIT 3`,
        )
        .bind(in3Days),
      db.prepare(
        `SELECT id, name, status, ab_state FROM campaigns WHERE status IN ('sending', 'paused') AND automation_id IS NULL ORDER BY started_at LIMIT 5`,
      ),
      db.prepare(`SELECT status, finished_at, started_at FROM sync_log WHERE system = 'photovate' ORDER BY started_at DESC LIMIT 1`),
      db.prepare(`SELECT platform, name, last_error FROM ad_accounts WHERE active = 1 AND last_error IS NOT NULL LIMIT 3`),
    ]);
    const n = (r: D1Result<unknown> | undefined) => Number((r?.results[0] as { n?: number } | undefined)?.n ?? 0);

    const backup = await loadBackupState(db);
    const backupProblem =
      backup.enabled && backup.lastError && (!backup.last || backup.lastError.at > backup.last.finishedAt) ? backup.lastError : null;
    const lastSync = (sync?.results[0] as { status: string; finished_at: string | null; started_at: string } | undefined) ?? null;

    return c.json({
      newLeads: { count: n(leads), oldest: (leads?.results[0] as { oldest: string | null } | undefined)?.oldest ?? null },
      whatsappUnread: n(wa),
      registrationsReview: n(regs),
      plantSuggestions: n(plants),
      crmWritesFailed: { count: n(crm), lastError: (crm?.results[0] as { err: string | null } | undefined)?.err ?? null },
      conversionsFailed: n(conv),
      hotContacts: n(hot),
      detractors: n(detractors),
      scheduled: scheduled?.results ?? [],
      running: ((running?.results ?? []) as { id: string; name: string; status: string; ab_state: string | null }[]).map((r) => {
        let ab: { phase?: string; decideAt?: string } | null = null;
        try {
          ab = r.ab_state ? (JSON.parse(r.ab_state) as { phase?: string; decideAt?: string }) : null;
        } catch {
          ab = null;
        }
        return { id: r.id, name: r.name, status: r.status, abTesting: ab?.phase === "testing", decideAt: ab?.phase === "testing" ? (ab.decideAt ?? null) : null };
      }),
      syncProblem: lastSync && lastSync.status !== "success" && lastSync.status !== "running" ? lastSync : null,
      backupProblem,
      adAccountErrors: ads?.results ?? [],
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
    return c.json({
      contacts: contacts?.results ?? [],
      campaigns: campaigns?.results ?? [],
      automations: automations?.results ?? [],
      segments: segments?.results ?? [],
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
