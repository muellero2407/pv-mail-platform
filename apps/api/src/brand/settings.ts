/** Markenvorlage (CI) für Newsletter – gespeichert in settings (key "brand"). Typ und Prüfung: @pv/shared. */
import { DEFAULT_BRAND, normalizeBrand, type Brand } from "@pv/shared";

export { DEFAULT_BRAND, normalizeBrand, type Brand };

export async function loadBrand(db: D1Database, publicBaseUrl: string | undefined): Promise<Brand> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = 'brand'`).first<{ value: string }>();
  let stored: unknown = null;
  try {
    stored = row ? JSON.parse(row.value) : null;
  } catch {
    stored = null;
  }
  return normalizeBrand(stored ?? DEFAULT_BRAND, publicBaseUrl);
}

export async function saveBrand(db: D1Database, brand: Brand, by: string, now: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('brand', ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .bind(JSON.stringify(brand), now, by)
    .run();
}
