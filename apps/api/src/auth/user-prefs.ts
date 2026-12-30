import { normalizeUserPrefs, type UserPrefs } from "@pv/shared";

const KEY = "user_prefs";

async function loadAll(db: D1Database): Promise<Record<string, unknown>> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(KEY).first<{ value: string }>();
  try {
    const v = row ? JSON.parse(row.value) : {};
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

export async function loadUserPrefs(db: D1Database, email: string): Promise<UserPrefs> {
  return normalizeUserPrefs((await loadAll(db))[email.toLowerCase()]);
}

export async function saveUserPrefs(db: D1Database, email: string, prefs: UserPrefs): Promise<void> {
  const all = await loadAll(db);
  all[email.toLowerCase()] = prefs;
  const now = new Date().toISOString();
  await db
    .prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .bind(KEY, JSON.stringify(all), now)
    .run();
}

/** Alle gespeicherten Einstellungen (E-Mail → Einstellungen). */
export async function loadAllUserPrefs(db: D1Database): Promise<Map<string, UserPrefs>> {
  const all = await loadAll(db);
  return new Map(Object.entries(all).map(([k, v]) => [k.toLowerCase(), normalizeUserPrefs(v)]));
}
