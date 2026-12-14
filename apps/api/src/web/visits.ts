import {
  DEFAULT_WEB_VISIT_SETTINGS,
  VISITOR_PARAM,
  VISITOR_TOKEN_RE,
  WEB_VISIT_LIMITS,
  normalizeWebVisitSettings,
  type WebVisitSettings,
} from "@pv/shared";
import type { Env } from "../env.js";
import { insertEventStmt } from "../lib/events.js";
import { newId } from "../lib/ids.js";
import { signId, verifySignedId } from "../lib/signed-id.js";

/**
 * Website-Besuche bekannter Kontakte.
 *
 * Ablauf:
 * - Die Website lädt /f/v.js als Opt-in-Code eines eigenen Borlabs-Dienstes (also erst nach Einwilligung).
 * - Wiedererkennung: Klick-Weiterleitung aus unseren Mails hängt ?mc_vid=<Kennung> an Links auf eigene Domains an,
 *   bzw. das Anfrageformular meldet die Kennung nach dem Absenden per postMessage an die Seite.
 *   Das Skript speichert sie im localStorage der Website (nur mit Einwilligung) und entfernt sie aus der Adresse.
 * - Je Seitenaufruf ein Beacon an POST /f/v: Kennung, Domain, Pfad (ohne Abfrageteil), Titel, Herkunfts-Domain.
 * Anonyme Besucher (ohne Kennung) werden nie erfasst. Keine IP, kein User-Agent gespeichert.
 */

const SETTINGS_KEY = "web_visits";
const TOKEN_CONTEXT = "visitor:v1:";
const MAX_BODY = 2_000;

export async function loadWebVisitSettings(db: D1Database): Promise<WebVisitSettings> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(SETTINGS_KEY).first<{ value: string }>();
  if (!row) return { ...DEFAULT_WEB_VISIT_SETTINGS };
  try {
    return normalizeWebVisitSettings(JSON.parse(row.value));
  } catch {
    return { ...DEFAULT_WEB_VISIT_SETTINGS };
  }
}

export async function saveWebVisitSettings(db: D1Database, s: WebVisitSettings, by: string, now: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .bind(SETTINGS_KEY, JSON.stringify(s), now, by)
    .run();
}

export function visitorToken(secret: string, contactId: string): Promise<string> {
  return signId(secret, TOKEN_CONTEXT, contactId);
}

export async function verifyVisitorToken(secret: string, token: string): Promise<string | null> {
  if (!VISITOR_TOKEN_RE.test(token)) return null;
  return verifySignedId(secret, TOKEN_CONTEXT, token);
}

/** Domain ohne „www.“, klein geschrieben; null bei ungültiger Eingabe. */
export function siteHost(input: string): string | null {
  try {
    return new URL(input.includes("://") ? input : `https://${input}`).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** Hängt die Besucherkennung an Links auf eigene Domains an (sonst unverändert). */
export function withVisitorParam(url: string, hosts: readonly string[], token: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  if (!/^https?:$/.test(u.protocol)) return url;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (!hosts.includes(host)) return url;
  u.searchParams.set(VISITOR_PARAM, token);
  return u.toString();
}

/** Kennung für einen Kontakt, wenn die Erfassung eingeschaltet ist (für Weiterleitung und Anfrageformular). */
export async function visitorTokenIfEnabled(env: Env, contactId: string | null): Promise<string | null> {
  if (!contactId || !env.UNSUBSCRIBE_SECRET) return null;
  const s = await loadWebVisitSettings(env.DB);
  if (!s.enabled) return null;
  return visitorToken(env.UNSUBSCRIBE_SECRET, contactId);
}

function cleanPath(p: unknown): string | null {
  if (typeof p !== "string" || !p.startsWith("/")) return null;
  // Nur der Pfad: Abfrageteil/Anker abschneiden (können Personendaten enthalten).
  const path = p.split(/[?#]/)[0]!.slice(0, 300);
  try {
    return decodeURI(path).slice(0, 300);
  } catch {
    return path;
  }
}

function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  return t || null;
}

export type VisitResult = "stored" | "duplicate" | "ignored";

/**
 * Nimmt einen Seitenaufruf an (POST /f/v). Antwort an den Browser ist immer gleich (204);
 * das Ergebnis dient nur Tests und Protokoll.
 */
export async function recordVisit(env: Env, rawBody: string, originHeader: string | null, hosts: readonly string[], now = new Date()): Promise<VisitResult> {
  if (!env.UNSUBSCRIBE_SECRET || rawBody.length > MAX_BODY) return "ignored";
  let body: Record<string, unknown>;
  try {
    const v = JSON.parse(rawBody) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return "ignored";
    body = v as Record<string, unknown>;
  } catch {
    return "ignored";
  }
  const origin = originHeader ? siteHost(originHeader) : null;
  const host = typeof body.h === "string" ? siteHost(body.h) : null;
  // Nur eigene Websites; Origin (vom Browser gesetzt) muss zur gemeldeten Domain passen.
  if (!origin || !host || origin !== host || !hosts.includes(host)) return "ignored";
  const path = cleanPath(body.p);
  if (!path) return "ignored";
  const token = typeof body.t === "string" ? body.t : "";
  const contactId = await verifyVisitorToken(env.UNSUBSCRIBE_SECRET, token);
  if (!contactId) return "ignored";

  const db = env.DB;
  const settings = await loadWebVisitSettings(db);
  if (!settings.enabled) return "ignored";
  const contact = await db.prepare(`SELECT id FROM contacts WHERE id = ?`).bind(contactId).first<{ id: string }>();
  if (!contact) return "ignored";

  const iso = now.toISOString();
  const dayStart = new Date(now.getTime() - 24 * 3600_000).toISOString();
  const last = await db
    .prepare(`SELECT host, path, created_at FROM web_visits WHERE contact_id = ? ORDER BY created_at DESC LIMIT 1`)
    .bind(contactId)
    .first<{ host: string; path: string; created_at: string }>();
  const gapMs = last ? now.getTime() - Date.parse(last.created_at) : Number.POSITIVE_INFINITY;
  // Neuladen derselben Seite binnen 30 s zählt nicht doppelt.
  if (last && last.host === host && last.path === path && gapMs < 30_000) return "duplicate";
  const today = await db
    .prepare(`SELECT COUNT(*) AS n FROM web_visits WHERE contact_id = ? AND created_at >= ?`)
    .bind(contactId, dayStart)
    .first<{ n: number }>();
  if ((today?.n ?? 0) >= WEB_VISIT_LIMITS.maxHitsPerDay) return "ignored";

  const sessionStart = gapMs >= WEB_VISIT_LIMITS.sessionGapMinutes * 60_000;
  const referrer = typeof body.r === "string" ? siteHost(body.r) : null;
  const stmts = [
    db
      .prepare(
        `INSERT INTO web_visits (id, contact_id, host, path, title, referrer_host, session_start, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(newId(), contactId, host, path, cleanText(body.ti, 200), referrer && referrer !== host ? referrer : null, sessionStart ? 1 : 0, iso),
  ];
  // Ein Ereignis je Besuch (nicht je Seite) – für spätere Auswertungen/Automationen.
  if (sessionStart) stmts.push(insertEventStmt(db, { type: "web.visit", channel: "web", contactId, data: { host, path }, occurredAt: iso }));
  await db.batch(stmts);
  return "stored";
}

/** Alte Besuche löschen (Minuten-Takt, höchstens 500 Zeilen je Takt, nur über den Index). */
export async function runWebVisitCleanupTick(env: Env, now = new Date()): Promise<number> {
  if (env.WORKER_ROLE === "public") return 0;
  const s = await loadWebVisitSettings(env.DB);
  const cutoff = new Date(now.getTime() - s.retentionDays * 86_400_000).toISOString();
  const r = await env.DB.prepare(
    `DELETE FROM web_visits WHERE id IN (SELECT id FROM web_visits WHERE created_at < ? ORDER BY created_at LIMIT 500)`,
  )
    .bind(cutoff)
    .run();
  return r.meta.changes ?? 0;
}

export interface ContactVisitSummary {
  visits14: number;
  pages14: number;
  lastVisitAt: string | null;
  topPages: { host: string; path: string; title: string | null; count: number }[];
  recent: { host: string; path: string; title: string | null; referrerHost: string | null; sessionStart: boolean; at: string }[];
}

export async function contactVisitSummary(db: D1Database, contactId: string, now = new Date()): Promise<ContactVisitSummary> {
  const since = new Date(now.getTime() - 14 * 86_400_000).toISOString();
  const [agg, top, recent] = await Promise.all([
    db
      .prepare(`SELECT COUNT(*) AS pages, SUM(session_start) AS visits FROM web_visits WHERE contact_id = ? AND created_at >= ?`)
      .bind(contactId, since)
      .first<{ pages: number; visits: number | null }>(),
    db
      .prepare(
        `SELECT host, path, MAX(title) AS title, COUNT(*) AS n FROM web_visits WHERE contact_id = ? AND created_at >= ?
         GROUP BY host, path ORDER BY n DESC, MAX(created_at) DESC LIMIT 5`,
      )
      .bind(contactId, since)
      .all<{ host: string; path: string; title: string | null; n: number }>(),
    db
      .prepare(
        `SELECT host, path, title, referrer_host, session_start, created_at FROM web_visits WHERE contact_id = ? ORDER BY created_at DESC LIMIT 30`,
      )
      .bind(contactId)
      .all<{ host: string; path: string; title: string | null; referrer_host: string | null; session_start: number; created_at: string }>(),
  ]);
  return {
    visits14: agg?.visits ?? 0,
    pages14: agg?.pages ?? 0,
    lastVisitAt: recent.results[0]?.created_at ?? null,
    topPages: top.results.map((r) => ({ host: r.host, path: r.path, title: r.title, count: r.n })),
    recent: recent.results.map((r) => ({
      host: r.host,
      path: r.path,
      title: r.title,
      referrerHost: r.referrer_host,
      sessionStart: r.session_start === 1,
      at: r.created_at,
    })),
  };
}

/** Übersicht für die Einstellungsseite (30 Tage). */
export async function webVisitOverview(db: D1Database, now = new Date()) {
  const since = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const [agg, pages, people] = await Promise.all([
    db
      .prepare(`SELECT COUNT(*) AS pages, SUM(session_start) AS visits, COUNT(DISTINCT contact_id) AS contacts FROM web_visits WHERE created_at >= ?`)
      .bind(since)
      .first<{ pages: number; visits: number | null; contacts: number }>(),
    db
      .prepare(
        `SELECT host, path, MAX(title) AS title, COUNT(*) AS n, COUNT(DISTINCT contact_id) AS contacts FROM web_visits WHERE created_at >= ?
         GROUP BY host, path ORDER BY contacts DESC, n DESC LIMIT 15`,
      )
      .bind(since)
      .all<{ host: string; path: string; title: string | null; n: number; contacts: number }>(),
    db
      .prepare(
        `SELECT v.contact_id, c.first_name, c.last_name, c.email, COUNT(*) AS n, SUM(v.session_start) AS visits, MAX(v.created_at) AS last_at
         FROM web_visits v JOIN contacts c ON c.id = v.contact_id WHERE v.created_at >= ?
         GROUP BY v.contact_id ORDER BY last_at DESC LIMIT 30`,
      )
      .bind(since)
      .all<{ contact_id: string; first_name: string | null; last_name: string | null; email: string | null; n: number; visits: number | null; last_at: string }>(),
  ]);
  return {
    pages30: agg?.pages ?? 0,
    visits30: agg?.visits ?? 0,
    contacts30: agg?.contacts ?? 0,
    topPages: pages.results.map((r) => ({ host: r.host, path: r.path, title: r.title, count: r.n, contacts: r.contacts })),
    recentContacts: people.results.map((r) => ({
      contactId: r.contact_id,
      name: [r.first_name, r.last_name].filter(Boolean).join(" ") || r.email || "(ohne Namen)",
      pages: r.n,
      visits: r.visits ?? 0,
      lastAt: r.last_at,
    })),
  };
}

/**
 * Das Skript für die Website (GET /f/v.js). Läuft nur, wenn der Borlabs-Dienst eingewilligt ist
 * (data-consent="borlabs", Standard) – bei data-consent="none" muss die Website selbst dafür sorgen.
 * Bei Widerruf (Ereignis borlabs-cookie-consent-saved ohne Einwilligung) wird die Kennung gelöscht.
 */
export function visitScript(serviceId: string): string {
  return `/* MC Marketing Cockpit – Website-Besuche bekannter Kontakte (nur nach Einwilligung) */
(function () {
  var s = document.currentScript; if (!s || !s.src) return;
  var base = new URL(s.src).origin, KEY = ${JSON.stringify(VISITOR_PARAM)}, RE = ${VISITOR_TOKEN_RE.toString()};
  var SID = s.getAttribute("data-service") || ${JSON.stringify(serviceId)}, mode = s.getAttribute("data-consent") || "borlabs";
  function ok() {
    if (mode === "none") return true;
    try { var B = window.BorlabsCookie; return !!(B && B.Consents && B.Consents.hasConsent(SID)); } catch (e) { return false; }
  }
  function get() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function put(v) { try { localStorage.setItem(KEY, v); } catch (e) {} }
  function clear() { try { localStorage.removeItem(KEY); } catch (e) {} }
  window.addEventListener("borlabs-cookie-consent-saved", function () { if (!ok()) clear(); });
  if (!ok()) return;
  try {
    var u = new URL(location.href), t = u.searchParams.get(KEY);
    if (t !== null) {
      if (RE.test(t)) put(t);
      u.searchParams.delete(KEY);
      history.replaceState(history.state, "", u.pathname + u.search + u.hash);
    }
  } catch (e) {}
  function ref() { try { var r = document.referrer ? new URL(document.referrer).hostname : ""; return r && r !== location.hostname ? r : ""; } catch (e) { return ""; } }
  function hit() {
    var t = get(); if (!t || !RE.test(t) || !ok()) return;
    var body = JSON.stringify({ t: t, h: location.hostname, p: location.pathname, ti: (document.title || "").slice(0, 200), r: ref() });
    try { if (navigator.sendBeacon && navigator.sendBeacon(base + "/f/v", new Blob([body], { type: "text/plain" }))) return; } catch (e) {}
    try { fetch(base + "/f/v", { method: "POST", body: body, mode: "no-cors", keepalive: true, credentials: "omit" }); } catch (e) {}
  }
  window.addEventListener("message", function (e) {
    if (e.origin !== base) return;
    var d = e.data;
    if (d && d.type === "pv-visitor" && typeof d.token === "string" && RE.test(d.token) && ok()) { var first = get() !== d.token; put(d.token); if (first) hit(); }
  });
  hit();
})();
`;
}
