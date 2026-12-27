/**
 * Werbe-Cockpit, Phase 6c: Anfragen, Projekte und Aufträge als Conversions an Google Ads und Meta zurückmelden.
 *
 * Datenschutz: übertragen werden NUR Klick-Kennungen (gclid/gbraid/wbraid bzw. fbclid → fbc) oder die Meta-Lead-ID,
 * Zeitpunkt, Stufe und ggf. Auftragswert – keine Namen, E-Mails oder Telefonnummern (auch nicht gehasht).
 *
 * Google (geprüft 2026-12-13): Seit 15.06.2026 müssen NEUE Offline-Conversion-Anbindungen die Data Manager API nutzen
 * (developers.google.com/google-ads/api/docs/conversions/upload-offline). POST https://datamanager.googleapis.com/v1/events:ingest,
 * Scope …/auth/datamanager, Dienstkonto als Nutzer im Google-Ads-Konto. destinations[] {reference, operatingAccount {accountType GOOGLE_ADS,
 * accountId}, loginAccount, productDestinationId = Conversion-Aktion (Typ UPLOAD_CLICKS, „Website (Import aus Klicks)“)},
 * events[] {destinationReferences, transactionId (Dedupe), eventTimestamp (RFC 3339), eventSource, adIdentifiers {gclid|gbraid|wbraid},
 * conversionValue, currency}, validateOnly. Fast-Fail: Fehler → nichts verarbeitet.
 *
 * Meta (geprüft 2026-12-13, Conversions API + „Conversions API for CRM integration“): POST /<DATASET_ID>/events mit data=[…],
 * event_time (Unix-Sekunden, höchstens 7 Tage zurück – sonst scheitert der ganze Stapel), action_source system_generated,
 * user_data.lead_id (Meta-Lead-Ads, CRM-Format mit custom_data.event_source=crm, lead_event_source) bzw. user_data.fbc
 * („fb.1.<ms erste Sichtung>.<fbclid>“, für Website-Anfragen), event_id = Dedupe, custom_data value/currency. Max. 1.000 je Stapel.
 */
import type { Env } from "../env.js";
import { newId } from "../lib/ids.js";
import { loadAttributionSettings } from "../tracking/attribution.js";
import { DATAMANAGER_SCOPE, googleAccessToken, parseServiceAccount, search } from "./google.js";
import type { AdAccountRow } from "./sync.js";
import { AdsApiError, cleanError, type AdPlatform, type FetchLike } from "./types.js";

export type ConversionStage = "lead" | "project" | "order";
export const STAGES: ConversionStage[] = ["lead", "project", "order"];
export const META_EVENT_NAME: Record<ConversionStage, string> = { lead: "Anfrage", project: "Projekt", order: "Auftrag" };
const LEAD_EVENT_SOURCE = "Marketing Cockpit";

export interface ConversionSettings {
  google: { enabled: boolean; accountId: string | null; actions: Partial<Record<ConversionStage, string>> };
  meta: { enabled: boolean; datasetId: string | null; stages: Record<ConversionStage, boolean>; testEventCode: string | null };
}

const KEY = "conversions";
const CURSOR_KEY = "conversion_cursor";
const LOOKBACK_MS = 60_000;
const INTAKE_LIMIT = 100;
const SEND_LIMIT = 50;
const MAX_ATTEMPTS = 6;
/** Meta lehnt Ereignisse älter als 7 Tage ab (ganzer Stapel) → mit Sicherheitsabstand vorher aussortieren. */
const META_MAX_AGE_MS = 7 * 86_400_000 - 2 * 3_600_000;
const defaultFetch: FetchLike = (input, init) => fetch(input, init);

export function defaultConversionSettings(): ConversionSettings {
  return { google: { enabled: false, accountId: null, actions: {} }, meta: { enabled: false, datasetId: null, stages: { lead: true, project: true, order: true }, testEventCode: null } };
}

export function cleanConversionSettings(raw: unknown): ConversionSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as { google?: Record<string, unknown>; meta?: Record<string, unknown> };
  const g = r.google ?? {};
  const m = r.meta ?? {};
  const actions: Partial<Record<ConversionStage, string>> = {};
  const ga = (g.actions && typeof g.actions === "object" ? g.actions : {}) as Record<string, unknown>;
  for (const s of STAGES) if (typeof ga[s] === "string" && /^\d{1,20}$/.test(ga[s] as string)) actions[s] = ga[s] as string;
  const ms = (m.stages && typeof m.stages === "object" ? m.stages : {}) as Record<string, unknown>;
  return {
    google: { enabled: g.enabled === true, accountId: typeof g.accountId === "string" && g.accountId.length <= 40 ? g.accountId : null, actions },
    meta: {
      enabled: m.enabled === true,
      datasetId: typeof m.datasetId === "string" && /^\d{5,20}$/.test(m.datasetId.trim()) ? m.datasetId.trim() : null,
      stages: { lead: ms.lead !== false, project: ms.project !== false, order: ms.order !== false },
      testEventCode: typeof m.testEventCode === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(m.testEventCode.trim()) ? m.testEventCode.trim() : null,
    },
  };
}

export async function loadConversionSettings(db: D1Database): Promise<ConversionSettings> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(KEY).first<{ value: string }>();
  if (!row) return defaultConversionSettings();
  try {
    return cleanConversionSettings(JSON.parse(row.value));
  } catch {
    return defaultConversionSettings();
  }
}

export async function saveConversionSettings(db: D1Database, s: ConversionSettings, by: string, now: string): Promise<void> {
  const stmts = [
    db
      .prepare(`INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
      .bind(KEY, JSON.stringify(s), now, by),
  ];
  // Beim ersten Einschalten startet die Aufnahme ab jetzt (keine rückwirkende Meldung alter Ereignisse).
  if (s.google.enabled || s.meta.enabled)
    stmts.push(db.prepare(`INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO NOTHING`).bind(CURSOR_KEY, now, now, by));
  await db.batch(stmts);
}

// ---------------------------------------------------------------------------
// Aufnahme: Ereignisse → Warteschlange ad_conversions
// ---------------------------------------------------------------------------

interface LeadRow {
  id: string;
  source: string;
  external_lead_id: string | null;
  click_id: string | null;
  click_id_type: string | null;
  contact_id: string | null;
  received_at: string;
}

interface Identifier {
  type: "gclid" | "gbraid" | "wbraid" | "fbclid" | "meta_lead_id";
  value: string;
}

const GOOGLE_IDS = new Set(["gclid", "gbraid", "wbraid"]);

/** Kennung einer Anfrage für eine Plattform (nur gültig aussehende Werte). */
export function leadIdentifier(platform: AdPlatform, l: Pick<LeadRow, "source" | "external_lead_id" | "click_id" | "click_id_type">): Identifier | null {
  const click = (l.click_id ?? "").trim();
  if (platform === "google_ads") {
    if (l.click_id_type && GOOGLE_IDS.has(l.click_id_type) && /^[\w-]{10,200}$/.test(click)) return { type: l.click_id_type as Identifier["type"], value: click };
    return null;
  }
  if (l.source === "meta_ads" && l.external_lead_id && /^\d{5,20}$/.test(l.external_lead_id)) return { type: "meta_lead_id", value: l.external_lead_id };
  if (l.click_id_type === "fbclid" && /^[\w-]{10,500}$/.test(click)) return { type: "fbclid", value: click };
  return null;
}

/** Letzte passende Anfrage eines Kontakts vor dem Projekt (innerhalb dealDays). */
async function attributedLead(db: D1Database, platform: AdPlatform, contactId: string, dealCreated: string, dealDays: number): Promise<{ lead: LeadRow; id: Identifier } | null> {
  const created = Date.parse(dealCreated);
  const rows = await db
    .prepare(
      `SELECT id, source, external_lead_id, click_id, click_id_type, contact_id, received_at FROM leads
       WHERE contact_id = ? AND is_test = 0 AND status NOT IN ('duplicate', 'rejected') AND received_at <= ? AND received_at >= ?
       ORDER BY received_at DESC LIMIT 20`,
    )
    .bind(contactId, new Date(created + 3_600_000).toISOString(), new Date(created - dealDays * 86_400_000).toISOString())
    .all<LeadRow>();
  for (const l of rows.results) {
    const id = leadIdentifier(platform, l);
    if (id) return { lead: l, id };
  }
  return null;
}

function stageEnabled(s: ConversionSettings, platform: AdPlatform, stage: ConversionStage): boolean {
  if (platform === "google_ads") return s.google.enabled && !!s.google.accountId && !!s.google.actions[stage];
  if (!s.meta.enabled || !s.meta.datasetId || !s.meta.stages[stage]) return false;
  return true;
}

interface Candidate {
  platform: AdPlatform;
  stage: ConversionStage;
  ref: string;
  leadId: string;
  dealId: string | null;
  id: Identifier;
  eventTime: string;
  value: number | null;
}

/** Ereignisse seit dem Cursor lesen und passende Conversions vormerken (idempotent über dedupe_key). */
export async function intakeConversions(env: Env, settings: ConversionSettings, now = new Date()): Promise<number> {
  const db = env.DB;
  const iso = now.toISOString();
  const cursorRow = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(CURSOR_KEY).first<{ value: string }>();
  const cursor = cursorRow?.value ?? iso;
  const attribution = await loadAttributionSettings(db);
  const orders = new Set(attribution.orderStatusIds);
  const events = await db
    .prepare(
      `SELECT id, type, contact_id, data, occurred_at, created_at FROM events
       WHERE created_at >= ? AND contact_id IS NOT NULL AND type IN ('lead.received', 'crm.deal.created', 'crm.deal.status_changed')
       ORDER BY created_at, id LIMIT ?`,
    )
    .bind(new Date(Date.parse(cursor) - LOOKBACK_MS).toISOString(), INTAKE_LIMIT)
    .all<{ id: string; type: string; contact_id: string; data: string; occurred_at: string; created_at: string }>();
  let newest = cursor;
  const cands: Candidate[] = [];
  for (const e of events.results) {
    if (e.created_at > newest) newest = e.created_at;
    let data: { leadId?: string; isTest?: boolean; dealId?: string; to?: string | null; status?: string | null } = {};
    try {
      data = JSON.parse(e.data) as typeof data;
    } catch {
      continue;
    }
    if (e.type === "lead.received") {
      if (data.isTest || !data.leadId) continue;
      const l = await db
        .prepare(`SELECT id, source, external_lead_id, click_id, click_id_type, contact_id, received_at FROM leads WHERE id = ? AND is_test = 0`)
        .bind(data.leadId)
        .first<LeadRow>();
      if (!l) continue;
      for (const platform of ["google_ads", "meta"] as AdPlatform[]) {
        if (!stageEnabled(settings, platform, "lead")) continue;
        const id = leadIdentifier(platform, l);
        // Meta: Rohanfrage nur für Lead-Ads-Formulare (CRM-Format); Website-Anfragen meldet das Pixel selbst.
        if (!id || (platform === "meta" && id.type !== "meta_lead_id")) continue;
        cands.push({ platform, stage: "lead", ref: l.id, leadId: l.id, dealId: null, id, eventTime: l.received_at, value: null });
      }
      continue;
    }
    if (!data.dealId) continue;
    const deal = await db
      .prepare(`SELECT id, contact_id, status_id, amount, coalesce(crm_created_at, created_at) AS created FROM crm_deals WHERE id = ? AND crm_deleted_at IS NULL`)
      .bind(data.dealId)
      .first<{ id: string; contact_id: string | null; status_id: string | null; amount: number | null; created: string }>();
    if (!deal?.contact_id) continue;
    const stages: ConversionStage[] = [];
    if (e.type === "crm.deal.created") {
      stages.push("project");
      if (data.status && orders.has(data.status)) stages.push("order");
    } else if (data.to && orders.has(data.to)) stages.push("order");
    for (const platform of ["google_ads", "meta"] as AdPlatform[]) {
      const wanted = stages.filter((s) => stageEnabled(settings, platform, s));
      if (!wanted.length) continue;
      const a = await attributedLead(db, platform, deal.contact_id, deal.created, attribution.dealDays);
      if (!a) continue;
      for (const stage of wanted)
        cands.push({ platform, stage, ref: deal.id, leadId: a.lead.id, dealId: deal.id, id: a.id, eventTime: e.occurred_at, value: stage === "order" && deal.amount ? deal.amount : null });
    }
  }
  const stmts = cands.map((c) =>
    db
      .prepare(
        `INSERT INTO ad_conversions (id, platform, stage, dedupe_key, lead_id, deal_id, identifier_type, identifier, event_time, value, currency, status, next_attempt_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'EUR', 'pending', ?, ?) ON CONFLICT (dedupe_key) DO NOTHING`,
      )
      .bind(newId(), c.platform, c.stage, `${c.platform}:${c.stage}:${c.ref}`, c.leadId, c.dealId, c.id.type, c.id.value, c.eventTime, c.value, iso, iso),
  );
  stmts.push(
    db.prepare(`INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, 'system') ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).bind(CURSOR_KEY, newest, iso),
  );
  await db.batch(stmts);
  return cands.length;
}

// ---------------------------------------------------------------------------
// Versand
// ---------------------------------------------------------------------------

export interface ConversionRow {
  id: string;
  platform: AdPlatform;
  stage: ConversionStage;
  dedupe_key: string;
  identifier_type: Identifier["type"];
  identifier: string;
  event_time: string;
  value: number | null;
  currency: string | null;
  attempts: number;
  lead_received_at?: string | null;
}

/** Request für die Data Manager API (ohne Personendaten). */
export function googleIngestBody(account: Pick<AdAccountRow, "external_id" | "login_customer_id">, actions: Partial<Record<ConversionStage, string>>, rows: ConversionRow[], validateOnly = false) {
  const used = [...new Set(rows.map((r) => r.stage))].filter((s) => actions[s]);
  return {
    destinations: used.map((stage) => ({
      reference: stage,
      operatingAccount: { accountType: "GOOGLE_ADS", accountId: account.external_id },
      ...(account.login_customer_id && account.login_customer_id !== account.external_id ? { loginAccount: { accountType: "GOOGLE_ADS", accountId: account.login_customer_id } } : {}),
      productDestinationId: actions[stage],
    })),
    events: rows
      .filter((r) => actions[r.stage])
      .map((r) => ({
        destinationReferences: [r.stage],
        transactionId: r.dedupe_key,
        eventTimestamp: r.event_time,
        eventSource: r.stage === "lead" ? "WEB" : "OTHER",
        adIdentifiers: { [r.identifier_type]: r.identifier },
        ...(r.value ? { conversionValue: r.value, currency: r.currency ?? "EUR" } : {}),
      })),
    ...(validateOnly ? { validateOnly: true } : {}),
  };
}

/** data-Parameter für Meta als JSON-Text (Lead-ID unverändert als Ziffernfolge, keine Rundung großer Zahlen). */
export function metaEventsJson(rows: ConversionRow[]): string {
  const parts = rows.map((r) => {
    const base: Record<string, unknown> = {
      event_name: META_EVENT_NAME[r.stage],
      event_time: Math.floor(Date.parse(r.event_time) / 1000),
      action_source: "system_generated",
      event_id: r.dedupe_key,
    };
    const custom: Record<string, unknown> = {};
    if (r.value) Object.assign(custom, { value: r.value, currency: r.currency ?? "EUR" });
    if (r.identifier_type === "meta_lead_id") {
      Object.assign(custom, { lead_event_source: LEAD_EVENT_SOURCE, event_source: "crm" });
      base.user_data = { lead_id: "__LEAD_ID__" };
    } else {
      const firstSeen = Date.parse(r.lead_received_at ?? r.event_time);
      base.user_data = { fbc: `fb.1.${firstSeen}.${r.identifier}` };
    }
    base.custom_data = custom;
    const json = JSON.stringify(base);
    return r.identifier_type === "meta_lead_id" && /^\d{5,20}$/.test(r.identifier) ? json.replace('"__LEAD_ID__"', r.identifier) : json;
  });
  return `[${parts.join(",")}]`;
}

async function sendGoogle(env: Env, settings: ConversionSettings, rows: ConversionRow[], fetchFn: FetchLike, validateOnly = false): Promise<void> {
  const account = settings.google.accountId ? await env.DB.prepare(`SELECT * FROM ad_accounts WHERE id = ? AND platform = 'google_ads'`).bind(settings.google.accountId).first<AdAccountRow>() : null;
  if (!account) throw new AdsApiError("Google: Kein Google-Ads-Konto für Conversions gewählt.", 400);
  const sa = parseServiceAccount(env.GOOGLE_ADS_SERVICE_ACCOUNT);
  if (!sa) throw new AdsApiError("Google: Secret GOOGLE_ADS_SERVICE_ACCOUNT fehlt.", 503);
  const token = await googleAccessToken(fetchFn, sa, new Date(), DATAMANAGER_SCOPE);
  const res = await fetchFn("https://datamanager.googleapis.com/v1/events:ingest", {
    method: "POST",
    redirect: "manual",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(googleIngestBody(account, settings.google.actions, rows, validateOnly)),
  });
  const b = (await res.json().catch(() => ({}))) as { error?: { message?: string; status?: string } };
  if (!res.ok || b.error) {
    const st = b.error?.status;
    const hint =
      st === "PERMISSION_DENIED"
        ? " (Data Manager API im Cloud-Projekt aktivieren, dem Dienstkonto die Rolle „Service Usage Consumer“ geben und es im Google-Ads-Konto freigeben)"
        : "";
    throw new AdsApiError(`Google Data Manager: ${cleanError(b.error?.message ?? `HTTP ${res.status}`)}${hint}`, res.status);
  }
}

async function sendMeta(env: Env, settings: ConversionSettings, rows: ConversionRow[], fetchFn: FetchLike): Promise<void> {
  if (!settings.meta.datasetId) throw new AdsApiError("Meta: Keine Datensatz-ID (Pixel) eingetragen.", 400);
  if (!env.META_ADS_ACCESS_TOKEN) throw new AdsApiError("Meta: Secret META_ADS_ACCESS_TOKEN fehlt.", 503);
  const body = new URLSearchParams({ data: metaEventsJson(rows), access_token: env.META_ADS_ACCESS_TOKEN });
  if (settings.meta.testEventCode) body.set("test_event_code", settings.meta.testEventCode);
  const res = await fetchFn(`https://graph.facebook.com/${env.META_GRAPH_VERSION ?? "v27.0"}/${settings.meta.datasetId}/events`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: body.toString(),
  });
  const b = (await res.json().catch(() => ({}))) as { events_received?: number; error?: { message?: string; code?: number } };
  if (!res.ok || b.error) {
    const code = b.error?.code;
    const hint = code === 190 ? " (Token ungültig)" : code === 200 || code === 10 ? " (Systemnutzer braucht Zugriff auf den Datensatz/Pixel)" : "";
    throw new AdsApiError(`Meta: ${cleanError(b.error?.message ?? `HTTP ${res.status}`)}${hint}`, res.status);
  }
}

/** Vorgemerkte Conversions senden: je Plattform ein Stapel; nach Fehlern einzeln mit Wartezeit, max. 6 Versuche. */
export async function sendPendingConversions(env: Env, settings: ConversionSettings, now = new Date(), fetchFn: FetchLike = defaultFetch): Promise<{ sent: number; failed: number; skipped: number }> {
  const db = env.DB;
  const iso = now.toISOString();
  const out = { sent: 0, failed: 0, skipped: 0 };
  // Meta: zu alte Ereignisse aussortieren (sonst scheitert der ganze Stapel).
  const tooOld = await db
    .prepare(`UPDATE ad_conversions SET status = 'skipped', last_error = 'Älter als 7 Tage – nimmt Meta nicht mehr an' WHERE status = 'pending' AND platform = 'meta' AND event_time < ?`)
    .bind(new Date(now.getTime() - META_MAX_AGE_MS).toISOString())
    .run();
  out.skipped += tooOld.meta.changes ?? 0;
  for (const platform of ["google_ads", "meta"] as AdPlatform[]) {
    const enabled = platform === "google_ads" ? settings.google.enabled : settings.meta.enabled;
    if (!enabled) continue;
    const rows = await db
      .prepare(
        `SELECT c.id, c.platform, c.stage, c.dedupe_key, c.identifier_type, c.identifier, c.event_time, c.value, c.currency, c.attempts, coalesce(json_extract(l.raw_payload, '$.adClickAt'), l.received_at) AS lead_received_at
         FROM ad_conversions c LEFT JOIN leads l ON l.id = c.lead_id
         WHERE c.status = 'pending' AND c.platform = ? AND (c.next_attempt_at IS NULL OR c.next_attempt_at <= ?)
         ORDER BY c.attempts, c.created_at LIMIT ?`,
      )
      .bind(platform, iso, SEND_LIMIT)
      .all<ConversionRow>();
    if (!rows.results.length) continue;
    let batch = rows.results.filter((r) => platform === "meta" || settings.google.actions[r.stage]);
    const noAction = rows.results.filter((r) => !batch.includes(r));
    for (const r of noAction) {
      await db.prepare(`UPDATE ad_conversions SET status = 'skipped', last_error = 'Keine Conversion-Aktion für diese Stufe gewählt' WHERE id = ?`).bind(r.id).run();
      out.skipped++;
    }
    // Nach einem Fehler einzeln senden, damit ein fehlerhafter Eintrag die anderen nicht blockiert.
    if (batch.some((r) => r.attempts > 0)) batch = batch.slice(0, 1);
    if (!batch.length) continue;
    try {
      if (platform === "google_ads") await sendGoogle(env, settings, batch, fetchFn);
      else await sendMeta(env, settings, batch, fetchFn);
      await db.batch(batch.map((r) => db.prepare(`UPDATE ad_conversions SET status = 'sent', sent_at = ?, last_error = NULL, attempts = attempts + 1 WHERE id = ?`).bind(iso, r.id)));
      out.sent += batch.length;
    } catch (e) {
      const msg = e instanceof AdsApiError ? e.message : cleanError(e instanceof Error ? e.message : String(e));
      await db.batch(
        batch.map((r) => {
          const attempts = r.attempts + 1;
          const final = attempts >= MAX_ATTEMPTS;
          const next = new Date(now.getTime() + Math.min(2 ** attempts * 5, 6 * 60) * 60_000).toISOString();
          return db
            .prepare(`UPDATE ad_conversions SET status = ?, attempts = ?, last_error = ?, next_attempt_at = ? WHERE id = ?`)
            .bind(final ? "failed" : "pending", attempts, msg, final ? null : next, r.id);
        }),
      );
      out.failed += batch.length;
    }
  }
  return out;
}

/** Minuten-Takt (nur Admin-Worker). */
export async function runConversionTick(env: Env, now = new Date(), fetchFn?: FetchLike): Promise<{ queued: number; sent: number }> {
  if (env.WORKER_ROLE === "public") return { queued: 0, sent: 0 };
  const settings = await loadConversionSettings(env.DB);
  if (!settings.google.enabled && !settings.meta.enabled) return { queued: 0, sent: 0 };
  const queued = await intakeConversions(env, settings, now);
  const r = await sendPendingConversions(env, settings, now, fetchFn);
  return { queued, sent: r.sent };
}

/** Google: Conversion-Aktionen vom Typ „Import aus Klicks“ für die Auswahl. */
export async function listGoogleUploadActions(env: Env, account: AdAccountRow, fetchFn: FetchLike = defaultFetch): Promise<{ id: string; name: string }[]> {
  const sa = parseServiceAccount(env.GOOGLE_ADS_SERVICE_ACCOUNT);
  if (!sa) throw new AdsApiError("Google: Secret GOOGLE_ADS_SERVICE_ACCOUNT fehlt.", 503);
  const token = await googleAccessToken(fetchFn, sa);
  const rows = await search(
    fetchFn,
    env.GOOGLE_ADS_API_VERSION ?? "v26",
    token,
    account.external_id,
    account.login_customer_id,
    "SELECT conversion_action.id, conversion_action.name, conversion_action.type FROM conversion_action WHERE conversion_action.type = 'UPLOAD_CLICKS' AND conversion_action.status = 'ENABLED'",
  );
  return rows
    .map((r) => (r.conversionAction ?? {}) as { id?: unknown; name?: unknown })
    .filter((a) => (typeof a.id === "string" || typeof a.id === "number") && typeof a.name === "string")
    .map((a) => ({ id: String(a.id), name: String(a.name) }));
}

/** Google-Verbindung prüfen, ohne etwas zu übertragen (validateOnly mit Beispiel-Ereignis). */
export async function testGoogleConversions(env: Env, settings: ConversionSettings, fetchFn: FetchLike = defaultFetch): Promise<void> {
  const stage = STAGES.find((s) => settings.google.actions[s]);
  if (!stage) throw new AdsApiError("Bitte mindestens eine Conversion-Aktion wählen.", 400);
  const sample: ConversionRow = {
    id: "test",
    platform: "google_ads",
    stage,
    dedupe_key: `test:${Date.now()}`,
    identifier_type: "gclid",
    identifier: "TEST_GCLID_NUR_PRUEFUNG",
    event_time: new Date().toISOString(),
    value: stage === "order" ? 1 : null,
    currency: "EUR",
    attempts: 0,
  };
  await sendGoogle(env, settings, [sample], fetchFn, true);
}
