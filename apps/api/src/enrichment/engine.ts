/**
 * Anreicherung aus eigenen Daten – keine externen Dienste, keine Daten verlassen das System.
 *
 * Je Kontakt berechnet (Spalten in contacts):
 * - lifecycle_stage: Kunde (Projekt mit Auftragsstatus) › Im Vertrieb (Projekt) › Interessent (Anfrage) › Abonnent › Kontakt
 * - first_channel / first_seen_at: wie und wann der Kontakt zum ersten Mal kam (Anfrage mit Werbeklick → Google/Meta)
 * - last_activity_at: letzte ECHTE Aktion (Klick/Öffnung ohne Scanner, Anfrage, bestätigte Anmeldung)
 * - email_type / phone_type: privat/geschäftlich/Sammeladresse, Mobil/Festnetz/Ausland
 * - enrichment (JSON): Hinweise – Tippfehler-Verdacht in der E-Mail, abweichende Angaben aus Anfragen bei Photovate-Kontakten
 *   (Photovate-Stammdaten werden NIE überschrieben; Kontakte nur bei uns füllt ingestLead bereits leere Felder).
 * Zusätzlich: Interessen aus Anfrageformularen → Merkmal „Interesse: …“ (einmal je Anfrage, nur Namen aus der Interessen-Liste).
 *
 * Takt (`runEnrichmentTick`, nur Admin-Worker): Ereignisse ab Cursor markieren betroffene Kontakte; dazu Kontakte ohne/mit
 * veralteter Anreicherung (enriched_at NULL oder updated_at neuer), je Takt höchstens RECOMPUTE_LIMIT.
 */
import {
  channelOfContactSource,
  emailType,
  emailTypoSuggestion,
  interestsFromAnswers,
  leadChannel,
  lifecycleStage,
  phoneType,
  type FirstChannel,
} from "@pv/shared";
import type { Env } from "../env.js";
import { newId } from "../lib/ids.js";
import { normalizePhone } from "../leads/landingpage.js";
import { loadAttributionSettings } from "../tracking/attribution.js";
import { loadInterests } from "../tracking/interests.js";
import { interestTagName } from "../tracking/links.js";
import { chooseGridOperator, loadPostalGrid } from "./grid.js";
import { runRoutingStep, type FetchLike } from "./routing.js";

const CURSOR_KEY = "enrichment_cursor";
const SETTLE_MS = 5_000;
const INTAKE_LIMIT = 300;
const RECOMPUTE_LIMIT = 200;
const CHUNK = 40;
/** Erste Anfrage zählt als Erstkontakt, wenn sie spätestens so kurz nach Anlage des Kontakts kam. */
const FIRST_LEAD_GRACE_MS = 10 * 60_000;
const TYPES = ["lead.received", "crm.deal.created", "crm.deal.status_changed", "contact.subscribed", "email.click", "email.open", "email.unsubscribed"];
const COMPARE_FIELDS = ["phone", "street", "postal_code", "city", "company"] as const;

const upsert = `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, 'system')
  ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`;

export interface Enrichment {
  emailTypo?: string;
  /** Angaben aus Anfragen, die von Photovate abweichen (zum Nachtragen in Photovate). */
  suggestions?: { field: (typeof COMPARE_FIELDS)[number]; value: string; at: string }[];
  leadCount?: number;
}

// ---------------------------------------------------------------------------
// Aufnahme: Ereignisse → betroffene Kontakte, Interessen aus Anfrageformularen
// ---------------------------------------------------------------------------

export async function intakeEnrichmentEvents(db: D1Database, now = new Date()): Promise<Set<string>> {
  const raw = (await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(CURSOR_KEY).first<{ value: string }>())?.value;
  if (!raw) {
    // Erster Lauf: Interessen aus allen bisherigen Anfragen übernehmen, danach ab jetzt (die übrigen Kontakte holt der Abgleich veralteter nach).
    const all = await db.prepare(`SELECT id FROM leads WHERE is_test = 0 AND contact_id IS NOT NULL`).all<{ id: string }>();
    await tagLeadInterests(db, all.results.map((l) => l.id), now.toISOString());
    await db.prepare(upsert).bind(CURSOR_KEY, `${new Date(now.getTime() - SETTLE_MS).toISOString()}|`, now.toISOString()).run();
    return new Set();
  }
  const [cAt, cId] = raw.split("|") as [string, string?];
  const events = await db
    .prepare(
      `SELECT id, type, contact_id, data, created_at FROM events
       WHERE (created_at > ? OR (created_at = ? AND id > ?)) AND created_at <= ?
         AND contact_id IS NOT NULL AND type IN (${TYPES.map(() => "?").join(", ")})
       ORDER BY created_at, id LIMIT ?`,
    )
    .bind(cAt, cAt, cId ?? "", new Date(now.getTime() - SETTLE_MS).toISOString(), ...TYPES, INTAKE_LIMIT)
    .all<{ id: string; type: string; contact_id: string; data: string; created_at: string }>();
  const touched = new Set<string>();
  const leadIds: string[] = [];
  for (const e of events.results) {
    touched.add(e.contact_id);
    if (e.type !== "lead.received") continue;
    try {
      const d = JSON.parse(e.data) as { leadId?: unknown; isTest?: unknown };
      if (typeof d.leadId === "string" && !d.isTest) leadIds.push(d.leadId);
    } catch {
      /* ungültig – überspringen */
    }
  }
  if (leadIds.length) await tagLeadInterests(db, leadIds, now.toISOString());
  const last = events.results[events.results.length - 1];
  if (last) await db.prepare(upsert).bind(CURSOR_KEY, `${last.created_at}|${last.id}`, now.toISOString()).run();
  return touched;
}

/** Interessen aus den Antworten der Anfragen → Merkmal „Interesse: …“ (nur Namen aus der Interessen-Liste). */
export async function tagLeadInterests(db: D1Database, leadIds: string[], iso: string): Promise<number> {
  const list = await loadInterests(db);
  if (!list.length) return 0;
  let added = 0;
  for (let i = 0; i < leadIds.length; i += CHUNK) {
    const ids = leadIds.slice(i, i + CHUNK);
    const rows = await db
      .prepare(`SELECT id, contact_id, raw_payload FROM leads WHERE id IN (${ids.map(() => "?").join(", ")}) AND contact_id IS NOT NULL AND is_test = 0`)
      .bind(...ids)
      .all<{ id: string; contact_id: string; raw_payload: string }>();
    const stmts: D1PreparedStatement[] = [];
    for (const l of rows.results) {
      let answers: Record<string, unknown> = {};
      try {
        const raw = JSON.parse(l.raw_payload) as { answers?: unknown };
        if (raw.answers && typeof raw.answers === "object") answers = raw.answers as Record<string, unknown>;
      } catch {
        continue;
      }
      for (const interest of interestsFromAnswers(answers, list)) {
        const name = interestTagName(interest);
        stmts.push(
          db.prepare(`INSERT OR IGNORE INTO tags (id, name, created_at) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM tags WHERE name = ?)`).bind(newId(), name, iso, name),
          db.prepare(`INSERT OR IGNORE INTO contact_tags (contact_id, tag_id, created_at) SELECT ?, id, ? FROM tags WHERE name = ?`).bind(l.contact_id, iso, name),
        );
        added++;
      }
    }
    if (stmts.length) await db.batch(stmts);
  }
  return added;
}

// ---------------------------------------------------------------------------
// Neuberechnung
// ---------------------------------------------------------------------------

interface ContactRow {
  id: string;
  photovate_id: string | null;
  email: string | null;
  phone: string | null;
  street: string | null;
  postal_code: string | null;
  city: string | null;
  company: string | null;
  status: string;
  source: string | null;
  created_at: string;
  updated_at: string;
  country: string | null;
  grid_operator_id: string | null;
  grid_operator_manual: number;
  enriched_at: string | null;
  [col: string]: unknown;
}

/** Abgeleitete Spalten in der Reihenfolge des UPDATE. Unveränderte Werte werden nicht neu geschrieben
 *  (jede geänderte indizierte Spalte kostet in D1 zusätzliche geschriebene Zeilen). */
const DERIVED = [
  "lifecycle_stage",
  "first_channel",
  "first_seen_at",
  "last_activity_at",
  "email_type",
  "phone_type",
  "enrichment",
  "geo_district_code",
  "geo_district",
  "geo_state",
  "distance_km",
  "drive_km",
  "drive_min",
  "grid_operator_id",
  "grid_operator_share",
  "enriched_at",
] as const;

interface LeadRow {
  contact_id: string;
  source: string;
  click_id_type: string | null;
  utm: string;
  contact_data: string | null;
  received_at: string;
}

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/straße|strasse/g, "str").replace(/[\s.,\-/()]+/g, "");
const same = (f: (typeof COMPARE_FIELDS)[number], a: string, b: string | null) =>
  f === "phone" ? (normalizePhone(a) ?? norm(a)) === (normalizePhone(b ?? "") ?? norm(b)) : norm(a) === norm(b);

/** Reichert die Kontakte neu an (Spalten + Hinweise). Liefert die Anzahl. */
export async function enrichContacts(db: D1Database, ids: string[], now = new Date()): Promise<number> {
  if (!ids.length) return 0;
  const iso = now.toISOString();
  const orders = (await loadAttributionSettings(db)).orderStatusIds;
  const origin = await loadOrigin(db);
  let done = 0;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK);
    const ph = part.map(() => "?").join(", ");
    const [contacts, leads, deals, activity] = await db.batch([
      db
        .prepare(`SELECT id, photovate_id, email, phone, street, postal_code, city, company, status, source, created_at, updated_at, country, grid_operator_id, grid_operator_manual, ${DERIVED.join(", ")} FROM contacts WHERE id IN (${ph})`)
        .bind(...part),
      db
        .prepare(
          `SELECT contact_id, source, click_id_type, utm, contact_data, received_at FROM leads
           WHERE contact_id IN (${ph}) AND is_test = 0 AND status NOT IN ('duplicate', 'rejected') ORDER BY received_at`,
        )
        .bind(...part),
      db
        .prepare(
          `SELECT contact_id, COUNT(*) AS n,
                  SUM(CASE WHEN status_id IN (SELECT value FROM json_each(?)) THEN 1 ELSE 0 END) AS orders
           FROM crm_deals WHERE contact_id IN (${ph}) AND crm_deleted_at IS NULL GROUP BY contact_id`,
        )
        .bind(JSON.stringify(orders), ...part),
      db
        .prepare(
          `SELECT contact_id, MAX(t) AS last FROM (
             SELECT contact_id, MAX(coalesce(clicked_at, opened_at)) AS t FROM messages WHERE contact_id IN (${ph}) AND (clicked_at IS NOT NULL OR opened_at IS NOT NULL) GROUP BY contact_id
             UNION ALL
             SELECT contact_id, MAX(occurred_at) FROM consents WHERE contact_id IN (${ph}) AND action = 'confirmed' AND method <> 'import' GROUP BY contact_id
           ) GROUP BY contact_id`,
        )
        .bind(...part, ...part),
    ]);
    const leadsBy = new Map<string, LeadRow[]>();
    for (const l of leads!.results as LeadRow[]) leadsBy.set(l.contact_id, [...(leadsBy.get(l.contact_id) ?? []), l]);
    const dealsBy = new Map((deals!.results as { contact_id: string; n: number; orders: number }[]).map((d) => [d.contact_id, d]));
    const actBy = new Map((activity!.results as { contact_id: string; last: string | null }[]).map((a) => [a.contact_id, a.last]));

    const plzs = [...new Set((contacts!.results as ContactRow[]).map((c) => germanPostalCode(c.postal_code, c.country)).filter((x): x is string => !!x))];
    const geo = new Map<string, PostalCode>();
    if (plzs.length) {
      const r = await db
        .prepare(`SELECT plz, place, district_code, district, state, lat, lon FROM postal_codes WHERE plz IN (${plzs.map(() => "?").join(", ")})`)
        .bind(...plzs)
        .all<PostalCode>();
      for (const g of r.results) geo.set(g.plz, g);
    }
    const routes = new Map<string, { drive_km: number | null; drive_min: number | null }>();
    if (plzs.length && origin) {
      const r = await db
        .prepare(`SELECT plz, drive_km, drive_min FROM postal_routes WHERE origin_plz = ? AND plz IN (${plzs.map(() => "?").join(", ")})`)
        .bind(origin.plz, ...plzs)
        .all<{ plz: string; drive_km: number | null; drive_min: number | null }>();
      for (const x of r.results) routes.set(x.plz, x);
    }

    const grid = await loadPostalGrid(db, plzs);

    const stmts: D1PreparedStatement[] = [];
    for (const c of contacts!.results as ContactRow[]) {
      const plz = germanPostalCode(c.postal_code, c.country);
      const g = geo.get(plz ?? "");
      // Netzbetreiber: Handzuordnung bleibt, sonst aus PLZ (+ Ort bei gemischten PLZ).
      const gridChoice = c.grid_operator_manual ? null : chooseGridOperator(grid.get(plz ?? "") ?? [], c.city);
      const gridId = c.grid_operator_manual ? c.grid_operator_id : (gridChoice?.id ?? null);
      const gridShare = c.grid_operator_manual ? null : (gridChoice?.share ?? null);
      const km = g && origin ? Math.round(distanceKm(origin.lat, origin.lon, g.lat, g.lon) * 10) / 10 : null;
      const route = g ? routes.get(g.plz) : undefined;
      const ls = leadsBy.get(c.id) ?? [];
      const d = dealsBy.get(c.id);
      const stage = lifecycleStage({ status: c.status, hasLead: ls.length > 0, hasDeal: !!d?.n, hasOrder: !!d?.orders });

      // Erstkontakt: erste Anfrage, wenn sie den Kontakt angelegt hat (oder davor lag), sonst Herkunft des Kontakts.
      const first = ls[0];
      let channel: FirstChannel = channelOfContactSource(c.source);
      let firstSeen = c.created_at;
      if (first && Date.parse(first.received_at) <= Date.parse(c.created_at) + FIRST_LEAD_GRACE_MS) {
        let utm: Record<string, unknown> = {};
        try {
          utm = JSON.parse(first.utm) as Record<string, unknown>;
        } catch {
          utm = {};
        }
        channel = leadChannel(first.source, first.click_id_type, utm);
        if (first.received_at < firstSeen) firstSeen = first.received_at;
      }

      const lastLead = ls[ls.length - 1]?.received_at ?? null;
      const last = [actBy.get(c.id) ?? null, lastLead].filter((x): x is string => !!x).sort().pop() ?? null;

      const info: Enrichment = {};
      const typo = emailTypoSuggestion(c.email);
      if (typo) info.emailTypo = typo;
      if (ls.length) info.leadCount = ls.length;
      if (c.photovate_id) {
        // Photovate bleibt führend: abweichende Angaben aus der jüngsten Anfrage nur als Hinweis.
        const sug: NonNullable<Enrichment["suggestions"]> = [];
        for (const l of [...ls].reverse()) {
          let cd: Record<string, unknown> = {};
          try {
            cd = l.contact_data ? (JSON.parse(l.contact_data) as Record<string, unknown>) : {};
          } catch {
            continue;
          }
          for (const f of COMPARE_FIELDS) {
            const v = typeof cd[f] === "string" ? (cd[f] as string).trim() : "";
            if (!v || sug.some((s) => s.field === f) || same(f, v, c[f])) continue;
            sug.push({ field: f, value: v.slice(0, 200), at: l.received_at });
          }
        }
        if (sug.length) info.suggestions = sug;
      }

      const values: Record<(typeof DERIVED)[number], unknown> = {
        lifecycle_stage: stage,
        first_channel: channel,
        first_seen_at: firstSeen,
        last_activity_at: last,
        email_type: emailType(c.email),
        phone_type: phoneType(normalizePhone(c.phone ?? "") ?? c.phone),
        enrichment: JSON.stringify(info),
        geo_district_code: g?.district_code ?? null,
        geo_district: g?.district ?? null,
        geo_state: g?.state ?? null,
        distance_km: km,
        drive_km: route?.drive_km ?? null,
        drive_min: route?.drive_min ?? null,
        grid_operator_id: gridId,
        grid_operator_share: gridShare,
        enriched_at: iso > c.updated_at ? iso : c.updated_at,
      };
      const changed = DERIVED.filter((col) => col === "enriched_at" || (values[col] ?? null) !== (c[col] ?? null));
      stmts.push(
        db
          .prepare(`UPDATE contacts SET ${changed.map((col) => `${col} = ?`).join(", ")} WHERE id = ?`)
          .bind(...changed.map((col) => values[col] ?? null), c.id),
      );
    }
    if (stmts.length) await db.batch(stmts);
    done += stmts.length;
  }
  return done;
}

// ---------------------------------------------------------------------------
// Umkreis: PLZ → Landkreis, Bundesland, Entfernung zum Firmensitz (GeoNames, CC BY 4.0, Tabelle postal_codes)
// ---------------------------------------------------------------------------

export interface PostalCode {
  plz: string;
  place: string;
  district_code: string;
  district: string;
  state: string;
  lat: number;
  lon: number;
}

export const DEFAULT_ORIGIN_PLZ = "97631";
const GEO_KEY = "geo";

/** Nur deutsche, fünfstellige PLZ (Land leer oder Deutschland). */
export function germanPostalCode(plz: string | null, country: string | null): string | null {
  const c = (country ?? "").trim().toLowerCase();
  if (c && !["de", "deu", "deutschland", "germany"].includes(c)) return null;
  const m = /^\s*(?:d-?\s*)?(\d{5})\s*$/i.exec(plz ?? "");
  return m ? m[1]! : null;
}

/** Luftlinie in km (Haversine). */
export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lon2 - lon1) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export async function loadOriginPlz(db: D1Database): Promise<string> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(GEO_KEY).first<{ value: string }>();
  try {
    const v = row ? (JSON.parse(row.value) as { originPostalCode?: unknown }) : {};
    return typeof v.originPostalCode === "string" && /^\d{5}$/.test(v.originPostalCode) ? v.originPostalCode : DEFAULT_ORIGIN_PLZ;
  } catch {
    return DEFAULT_ORIGIN_PLZ;
  }
}

export async function loadOrigin(db: D1Database): Promise<PostalCode | null> {
  const plz = await loadOriginPlz(db);
  return db.prepare(`SELECT plz, place, district_code, district, state, lat, lon FROM postal_codes WHERE plz = ?`).bind(plz).first<PostalCode>();
}

/** Firmensitz speichern; alle Kontakte mit PLZ werden neu berechnet. false = PLZ unbekannt. */
export async function saveOriginPlz(db: D1Database, plz: string, by: string, now = new Date()): Promise<boolean> {
  const known = await db.prepare(`SELECT 1 FROM postal_codes WHERE plz = ?`).bind(plz).first();
  if (!known) return false;
  const iso = now.toISOString();
  await db.batch([
    db.prepare(upsert.replace("'system'", "?")).bind(GEO_KEY, JSON.stringify({ originPostalCode: plz }), iso, by),
    db.prepare(`UPDATE contacts SET enriched_at = NULL WHERE postal_code IS NOT NULL`),
  ]);
  return true;
}

const CONTACT_CURSOR_KEY = "enrichment_contact_cursor";

/**
 * Kontakte mit veralteter Anreicherung – ohne Vollscan (D1 zählt jede gelesene Zeile):
 * 1. enriched_at NULL (neu oder zurückgesetzt) über den Teilindex idx_contacts_enrich_due,
 * 2. seit dem letzten Takt geänderte Kontakte über eine Lesemarke (updated_at, id) auf idx_contacts_updated.
 */
async function staleContacts(db: D1Database, limit: number): Promise<string[]> {
  const ids = new Set<string>();
  const due = await db.prepare(`SELECT id FROM contacts WHERE enriched_at IS NULL LIMIT ?`).bind(limit).all<{ id: string }>();
  for (const r of due.results) ids.add(r.id);
  if (ids.size >= limit) return [...ids];

  const raw = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(CONTACT_CURSOR_KEY).first<{ value: string }>();
  const [at, id] = raw ? (JSON.parse(raw.value) as [string, string]) : ["", ""];
  const changed = await db
    .prepare(`SELECT id, updated_at, enriched_at FROM contacts WHERE (updated_at, id) > (?, ?) ORDER BY updated_at, id LIMIT ?`)
    .bind(at, id, limit - ids.size)
    .all<{ id: string; updated_at: string; enriched_at: string | null }>();
  for (const r of changed.results) if (!r.enriched_at || r.updated_at > r.enriched_at) ids.add(r.id);
  const lastRow = changed.results[changed.results.length - 1];
  if (lastRow) {
    await db
      .prepare(upsert)
      .bind(CONTACT_CURSOR_KEY, JSON.stringify([lastRow.updated_at, lastRow.id]), new Date().toISOString())
      .run();
  }
  return [...ids];
}

/** Alle Kontakte mit Projekt neu einstufen (z. B. nach Änderung des Auftragsstatus). */
export function markDealContactsStale(db: D1Database): D1PreparedStatement {
  return db.prepare(`UPDATE contacts SET enriched_at = NULL WHERE id IN (SELECT contact_id FROM crm_deals WHERE contact_id IS NOT NULL)`);
}

export async function runEnrichmentTick(env: Env, now = new Date(), fetchFn?: FetchLike): Promise<{ touched: number; enriched: number; routed: number }> {
  if (env.WORKER_ROLE === "public") return { touched: 0, enriched: 0, routed: 0 };
  const db = env.DB;
  // Fahrstrecken für neue PLZ zuerst (markiert betroffene Kontakte zur Neuberechnung). Fehler bremsen die Anreicherung nicht.
  const routed = await runRoutingStep(env, await loadOrigin(db), now, fetchFn).catch((e: unknown) => {
    console.error("Fahrstrecken:", e instanceof Error ? e.message : String(e));
    return 0;
  });
  const touched = await intakeEnrichmentEvents(db, now);
  let enriched = await enrichContacts(db, [...touched], now);
  const stale = (await staleContacts(db, RECOMPUTE_LIMIT)).filter((id) => !touched.has(id));
  enriched += await enrichContacts(db, stale, now);
  return { touched: touched.size, enriched, routed };
}
