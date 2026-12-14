/**
 * Eigene Bausteine: fertig gestaltete Abschnitte (ein oder mehrere Editor-Bausteine), die das Team in jedem
 * Newsletter wieder einfügen kann. Gespeichert als JSON in settings (key "saved_blocks").
 * Der Inhalt ist Editor-Design (wie templates.design_json) – geprüft werden nur Form und Größe;
 * beim Einfügen vergibt der Browser neue Baustein-IDs, beim Versand gilt das normale Erzeugen und Prüfen.
 */
import { Hono } from "hono";
import { newId } from "../lib/ids.js";
import type { AppEnv } from "../types.js";

export const MAX_SAVED_BLOCKS = 60;
export const MAX_BLOCKS_PER_ENTRY = 20;
const MAX_ENTRY_BYTES = 100_000;
const KEY = "saved_blocks";

export interface SavedBlock {
  id: string;
  name: string;
  blocks: Record<string, unknown>[];
  createdAt: string;
  createdBy: string;
}

export async function loadSavedBlocks(db: D1Database): Promise<SavedBlock[]> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(KEY).first<{ value: string }>();
  if (!row) return [];
  try {
    const v = JSON.parse(row.value) as unknown;
    return Array.isArray(v) ? (v as SavedBlock[]) : [];
  } catch {
    return [];
  }
}

async function store(db: D1Database, list: SavedBlock[], by: string, now: string) {
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .bind(KEY, JSON.stringify(list), now, by)
    .run();
}

/** Prüft die Bausteine eines Eintrags (Objekte mit Typ, ohne Bedingung „nur für bestimmte Empfänger“). */
export function cleanBlocks(raw: unknown): { blocks: Record<string, unknown>[] } | { error: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { error: "blocks_missing" };
  if (raw.length > MAX_BLOCKS_PER_ENTRY) return { error: "too_many_blocks" };
  const blocks: Record<string, unknown>[] = [];
  for (const b of raw) {
    if (!b || typeof b !== "object" || Array.isArray(b) || typeof (b as { type?: unknown }).type !== "string") return { error: "invalid_block" };
    // Bedingungen hängen am Newsletter (Zielgruppen ändern sich) → nicht mitspeichern.
    const { audience: _a, ...rest } = b as Record<string, unknown>;
    blocks.push(rest);
  }
  if (JSON.stringify(blocks).length > MAX_ENTRY_BYTES) return { error: "too_large" };
  return { blocks };
}

export function savedBlockRoutes() {
  const app = new Hono<AppEnv>();

  app.get("/", async (c) => c.json({ items: await loadSavedBlocks(c.env.DB) }));

  app.post("/", async (c) => {
    const body = await c.req.json<{ name?: unknown; blocks?: unknown }>().catch(() => null);
    const name = typeof body?.name === "string" ? body.name.replace(/\s+/g, " ").trim().slice(0, 80) : "";
    if (!name) return c.json({ error: "name_missing" }, 400);
    const r = cleanBlocks(body?.blocks);
    if ("error" in r) return c.json({ error: r.error }, 400);
    const list = await loadSavedBlocks(c.env.DB);
    if (list.length >= MAX_SAVED_BLOCKS) return c.json({ error: "too_many" }, 400);
    if (list.some((x) => x.name.toLocaleLowerCase("de-DE") === name.toLocaleLowerCase("de-DE"))) return c.json({ error: "name_taken" }, 409);
    const now = new Date().toISOString();
    const by = c.get("user").email;
    const item: SavedBlock = { id: newId(), name, blocks: r.blocks, createdAt: now, createdBy: by };
    await store(c.env.DB, [...list, item], by, now);
    return c.json({ item }, 201);
  });

  /** Umbenennen. */
  app.put("/:id", async (c) => {
    const body = await c.req.json<{ name?: unknown }>().catch(() => null);
    const name = typeof body?.name === "string" ? body.name.replace(/\s+/g, " ").trim().slice(0, 80) : "";
    if (!name) return c.json({ error: "name_missing" }, 400);
    const list = await loadSavedBlocks(c.env.DB);
    const item = list.find((x) => x.id === c.req.param("id"));
    if (!item) return c.json({ error: "not_found" }, 404);
    if (list.some((x) => x.id !== item.id && x.name.toLocaleLowerCase("de-DE") === name.toLocaleLowerCase("de-DE"))) return c.json({ error: "name_taken" }, 409);
    item.name = name;
    await store(c.env.DB, list, c.get("user").email, new Date().toISOString());
    return c.json({ item });
  });

  app.delete("/:id", async (c) => {
    const list = await loadSavedBlocks(c.env.DB);
    const next = list.filter((x) => x.id !== c.req.param("id"));
    if (next.length === list.length) return c.json({ error: "not_found" }, 404);
    await store(c.env.DB, next, c.get("user").email, new Date().toISOString());
    return c.json({ ok: true });
  });

  return app;
}
