/**
 * Markenvorlagen (CI) für Newsletter – mehrere benannte Vorlagen, eine davon Standard.
 * Gespeichert als JSON in settings (key "brand_templates"). Bis 2026-12-13 gab es nur eine Vorlage
 * (key "brand"); sie wird beim ersten Lesen als „Standard“ übernommen.
 * Typ und Prüfung einer einzelnen Vorlage: @pv/shared (normalizeBrand).
 */
import { DEFAULT_BRAND, normalizeBrand, type Brand } from "@pv/shared";
import { newId } from "../lib/ids.js";

export { DEFAULT_BRAND, normalizeBrand, type Brand };

export const MAX_BRAND_TEMPLATES = 20;
export const STANDARD_ID = "standard";

export interface BrandTemplate {
  id: string;
  name: string;
  brand: Brand;
}
export interface BrandTemplates {
  defaultId: string;
  items: BrandTemplate[];
}

async function readSetting(db: D1Database, key: string): Promise<unknown> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(key).first<{ value: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.value);
  } catch {
    return null;
  }
}

const cleanName = (raw: unknown, fallback: string) => (typeof raw === "string" && raw.trim() ? raw.trim().slice(0, 80) : fallback);

export async function loadBrandTemplates(db: D1Database, publicBaseUrl: string | undefined): Promise<BrandTemplates> {
  const stored = (await readSetting(db, "brand_templates")) as { defaultId?: unknown; items?: unknown } | null;
  if (stored && Array.isArray(stored.items) && stored.items.length) {
    const seen = new Set<string>();
    const items: BrandTemplate[] = [];
    for (const raw of stored.items as { id?: unknown; name?: unknown; brand?: unknown }[]) {
      if (typeof raw?.id !== "string" || seen.has(raw.id)) continue;
      seen.add(raw.id);
      items.push({ id: raw.id, name: cleanName(raw.name, "Vorlage"), brand: normalizeBrand(raw.brand, publicBaseUrl) });
    }
    if (items.length) {
      const defaultId = typeof stored.defaultId === "string" && seen.has(stored.defaultId) ? stored.defaultId : items[0]!.id;
      return { defaultId, items };
    }
  }
  // Übernahme der früheren Einzel-Vorlage bzw. HubSpot-Stil als Standard
  const legacy = await readSetting(db, "brand");
  return { defaultId: STANDARD_ID, items: [{ id: STANDARD_ID, name: "Standard", brand: normalizeBrand(legacy ?? DEFAULT_BRAND, publicBaseUrl) }] };
}

export async function saveBrandTemplates(db: D1Database, data: BrandTemplates, by: string, now: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('brand_templates', ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .bind(JSON.stringify(data), now, by)
    .run();
}

/** Vorlage eines Newsletters (null/unbekannt → Standard). */
export async function loadBrandFor(db: D1Database, publicBaseUrl: string | undefined, id: string | null): Promise<BrandTemplate & { isDefault: boolean }> {
  const t = await loadBrandTemplates(db, publicBaseUrl);
  const found = (id && t.items.find((i) => i.id === id)) || t.items.find((i) => i.id === t.defaultId) || t.items[0]!;
  return { ...found, isDefault: found.id === t.defaultId };
}

/** Standard-Vorlage (für Stellen ohne eigenen Newsletter-Bezug). */
export async function loadBrand(db: D1Database, publicBaseUrl: string | undefined): Promise<Brand> {
  return (await loadBrandFor(db, publicBaseUrl, null)).brand;
}

export function newTemplateId(): string {
  return newId();
}
