/**
 * Fahrstrecke und Fahrzeit vom Firmensitz zu den PLZ der Kontakte – über OpenRouteService (HeiGIT, Heidelberg).
 *
 * Geprüft 2026-12-13:
 * - Matrix-Endpunkt (giscience.github.io/openrouteservice/api-reference/endpoints/matrix/): Body {locations: [[lon, lat], …],
 *   sources, destinations (Indizes in locations), metrics ["distance","duration"], units "km"}; Antwort durations (Sekunden)
 *   und distances als Arrays je Quelle.
 * - Grenzen (openrouteservice.org/restrictions/ → „Hosted API Restrictions“): max. 3.500 Verbindungen
 *   (Quellen × Ziele) je Anfrage.
 * - Adresse und Schlüssel: offizielle Python-Bibliothek (GIScience/openrouteservice-py): Basis https://api.heigit.org,
 *   Pfad /openrouteservice/v2/matrix/<profil>/json, Header „Authorization: <Schlüssel>“; Profil Auto = driving-car.
 * Tageskontingent nicht einsehbar (Kontoseite) → sparsam: eine Anfrage je Takt, nur fehlende PLZ, Pause bei Fehlern.
 *
 * Datenschutz: übertragen werden NUR Koordinaten der PLZ-Mittelpunkte (Firmensitz + Ziel-PLZ), keine Kontaktdaten.
 */
import type { Env } from "../env.js";
import type { PostalCode } from "./engine.js";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
const defaultFetch: FetchLike = (input, init) => fetch(input, init);

const KEY = "geo_routing";
const DEFAULT_BASE = "https://api.heigit.org/openrouteservice";
/** 1 Quelle × 500 Ziele = 500 Verbindungen (Grenze 3.500). */
const BATCH = 500;
const PAUSE_MS = 60 * 60_000;
const PAUSE_AUTH_MS = 6 * 60 * 60_000;

export interface RoutingState {
  pausedUntil?: string;
  lastError?: string | null;
  lastSuccessAt?: string;
  lastAttemptAt?: string;
}

export async function loadRoutingState(db: D1Database): Promise<RoutingState> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(KEY).first<{ value: string }>();
  try {
    return row ? (JSON.parse(row.value) as RoutingState) : {};
  } catch {
    return {};
  }
}

async function saveState(db: D1Database, s: RoutingState, iso: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, 'system')
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(KEY, JSON.stringify(s), iso)
    .run();
}

/** PLZ von Kontakten, für die zum aktuellen Firmensitz noch keine Fahrstrecke vorliegt. */
export async function pendingRoutePlz(db: D1Database, originPlz: string, limit = BATCH): Promise<PostalCode[]> {
  const r = await db
    .prepare(
      `SELECT p.plz, p.place, p.district_code, p.district, p.state, p.lat, p.lon FROM postal_codes p
       WHERE p.plz IN (SELECT DISTINCT trim(postal_code) FROM contacts WHERE postal_code IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM postal_routes r WHERE r.origin_plz = ? AND r.plz = p.plz)
       LIMIT ?`,
    )
    .bind(originPlz, limit)
    .all<PostalCode>();
  return r.results;
}

export async function countPendingRoutes(db: D1Database, originPlz: string): Promise<number> {
  const r = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM postal_codes p
       WHERE p.plz IN (SELECT DISTINCT trim(postal_code) FROM contacts WHERE postal_code IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM postal_routes r WHERE r.origin_plz = ? AND r.plz = p.plz)`,
    )
    .bind(originPlz)
    .first<{ n: number }>();
  return r?.n ?? 0;
}

export function matrixBody(origin: Pick<PostalCode, "lat" | "lon">, targets: Pick<PostalCode, "lat" | "lon">[]) {
  return {
    locations: [[origin.lon, origin.lat], ...targets.map((t) => [t.lon, t.lat])],
    sources: [0],
    destinations: targets.map((_, i) => i + 1),
    metrics: ["distance", "duration"],
    units: "km",
  };
}

/**
 * Ein Schritt: bis zu 500 fehlende PLZ abfragen und speichern; betroffene Kontakte werden neu angereichert.
 * Liefert die Anzahl gespeicherter PLZ (0 = nichts zu tun, kein Schlüssel oder Pause).
 */
export async function runRoutingStep(env: Env, origin: PostalCode | null, now = new Date(), fetchFn: FetchLike = defaultFetch): Promise<number> {
  const key = env.ORS_API_KEY?.trim();
  if (!key || !origin) return 0;
  const db = env.DB;
  const iso = now.toISOString();
  const state = await loadRoutingState(db);
  if (state.pausedUntil && state.pausedUntil > iso) return 0;
  const targets = await pendingRoutePlz(db, origin.plz);
  if (!targets.length) return 0;

  const base = (env.ORS_BASE_URL?.trim() || DEFAULT_BASE).replace(/\/+$/, "");
  let res: Response;
  try {
    res = await fetchFn(`${base}/v2/matrix/driving-car/json`, {
      method: "POST",
      headers: { Authorization: key, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(matrixBody(origin, targets)),
      redirect: "manual",
    });
  } catch (e) {
    await saveState(db, { ...state, lastAttemptAt: iso, lastError: `Verbindung fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300), pausedUntil: new Date(now.getTime() + PAUSE_MS).toISOString() }, iso);
    return 0;
  }
  if (!res.ok) {
    let detail = "";
    try {
      const j = (await res.json()) as { error?: { message?: string } | string; message?: string };
      detail = typeof j.error === "string" ? j.error : (j.error?.message ?? j.message ?? "");
    } catch {
      /* kein JSON */
    }
    const auth = res.status === 401 || res.status === 403;
    const msg = auth
      ? "OpenRouteService: Schlüssel ungültig oder ohne Berechtigung (Secret ORS_API_KEY prüfen)."
      : res.status === 429
        ? "OpenRouteService: Kontingent erschöpft – neuer Versuch in einer Stunde."
        : `OpenRouteService: Fehler ${res.status}${detail ? ` (${detail})` : ""}`;
    await saveState(db, { ...state, lastAttemptAt: iso, lastError: msg.slice(0, 300), pausedUntil: new Date(now.getTime() + (auth ? PAUSE_AUTH_MS : PAUSE_MS)).toISOString() }, iso);
    return 0;
  }
  const data = (await res.json()) as { durations?: (number | null)[][]; distances?: (number | null)[][] };
  const dur = data.durations?.[0] ?? [];
  const dist = data.distances?.[0] ?? [];
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const stmts: D1PreparedStatement[] = targets.map((t, i) => {
    const km = num(dist[i]);
    const sec = num(dur[i]);
    return db
      .prepare(`INSERT OR REPLACE INTO postal_routes (origin_plz, plz, drive_km, drive_min, computed_at) VALUES (?, ?, ?, ?, ?)`)
      .bind(origin.plz, t.plz, km === null ? null : Math.round(km * 10) / 10, sec === null ? null : Math.round(sec / 6) / 10, iso);
  });
  const plzs = targets.map((t) => t.plz);
  for (let i = 0; i < plzs.length; i += 90) {
    const part = plzs.slice(i, i + 90);
    stmts.push(db.prepare(`UPDATE contacts SET enriched_at = NULL WHERE trim(postal_code) IN (${part.map(() => "?").join(", ")})`).bind(...part));
  }
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  await saveState(db, { lastAttemptAt: iso, lastSuccessAt: iso, lastError: null }, iso);
  return targets.length;
}
