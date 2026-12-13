/**
 * Feste Auswahlliste der Interessen (Einstellungen → Interessen). Im Editor kann nur daraus gewählt werden,
 * damit nicht beliebig viele ähnliche Merkmale entstehen. Gespeichert in settings (key "interests").
 */
import { INTEREST_PREFIX, normalizeInterest } from "./links.js";

export const DEFAULT_INTERESTS = [
  "Photovoltaik",
  "Stromspeicher",
  "Wallbox",
  "Wärmepumpe",
  "Notstrom",
  "Förderung & Finanzierung",
  "Wartung & Service",
];
export const MAX_INTERESTS = 30;

export async function loadInterests(db: D1Database): Promise<string[]> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = 'interests'`).first<{ value: string }>();
  if (!row) return [...DEFAULT_INTERESTS];
  try {
    const v = JSON.parse(row.value) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [...DEFAULT_INTERESTS];
  } catch {
    return [...DEFAULT_INTERESTS];
  }
}

/** Prüft und bereinigt eine Liste; Fehlercode oder bereinigte Liste. */
export function cleanInterests(raw: unknown): { list: string[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: "invalid" };
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of raw) {
    if (typeof x !== "string") return { error: "invalid" };
    const v = normalizeInterest(x);
    if (!v) continue;
    const key = v.toLocaleLowerCase("de-DE");
    if (seen.has(key)) return { error: "duplicate" };
    seen.add(key);
    out.push(v);
  }
  if (out.length > MAX_INTERESTS) return { error: "too_many" };
  return { list: out };
}

export async function saveInterests(db: D1Database, list: string[], by: string, now: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('interests', ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .bind(JSON.stringify(list), now, by)
    .run();
}

/** Anzahl Kontakte je Interesse (auch für Merkmale, die nicht mehr in der Liste stehen). */
export async function interestCounts(db: D1Database): Promise<Record<string, number>> {
  const rows = await db
    .prepare(
      `SELECT t.name, COUNT(ct.contact_id) AS n FROM tags t LEFT JOIN contact_tags ct ON ct.tag_id = t.id
       WHERE substr(t.name, 1, ?) = ? GROUP BY t.id`,
    )
    .bind(INTEREST_PREFIX.length, INTEREST_PREFIX)
    .all<{ name: string; n: number }>();
  return Object.fromEntries(rows.results.map((r) => [r.name.slice(INTEREST_PREFIX.length), r.n]));
}
