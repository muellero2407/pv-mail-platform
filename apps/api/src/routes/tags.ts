import { Hono } from "hono";
import { newId } from "../lib/ids.js";
import { INTEREST_PREFIX } from "../tracking/links.js";
import type { AppEnv } from "../types.js";

/**
 * Einstellungen → Merkmale: feste Liste eigener Merkmale (Tabelle tags, ohne „Interesse: …“, die unter Interessen gepflegt werden).
 * In Automationen kann nur aus dieser Liste gewählt werden, damit keine Schreibvarianten entstehen.
 */
export const MAX_TAG_LENGTH = 60;

export function cleanTagName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.replace(/\s+/g, " ").trim().slice(0, MAX_TAG_LENGTH);
  if (name.length < 2) return null;
  if (name.toLowerCase().startsWith(INTEREST_PREFIX.trim().toLowerCase())) return null;
  return name;
}

interface TagRow {
  id: string;
  name: string;
}

/** Durchläuft die Schritte einer gespeicherten Automation (auch in Zweigen) und ändert sie bei Bedarf. */
function walkSteps(steps: unknown, fn: (s: Record<string, unknown>) => boolean): boolean {
  let changed = false;
  if (!Array.isArray(steps)) return false;
  for (const s of steps) {
    if (!s || typeof s !== "object") continue;
    const o = s as Record<string, unknown>;
    if (fn(o)) changed = true;
    if (o.type === "condition") {
      if (walkSteps(o.yes, fn)) changed = true;
      if (walkSteps(o.no, fn)) changed = true;
    }
  }
  return changed;
}

async function automationUses(db: D1Database, tag: TagRow): Promise<string[]> {
  const rows = await db.prepare(`SELECT name, definition FROM automations WHERE status <> 'archived'`).all<{ name: string; definition: string }>();
  const out: string[] = [];
  for (const r of rows.results) {
    let used = false;
    try {
      walkSteps((JSON.parse(r.definition) as { steps?: unknown }).steps, (o) => {
        if (o.type === "tag" && o.tag === tag.name) used = true;
        if (o.type === "condition" && Array.isArray(o.rules))
          for (const rule of o.rules as { field?: string; values?: unknown[] }[]) if (rule.field === "tag" && rule.values?.includes(tag.id)) used = true;
        return false;
      });
    } catch {
      /* ungültige Definition ignorieren */
    }
    if (used) out.push(r.name);
  }
  return out;
}

/** Umbenennen/Zusammenführen in allen Automationen nachziehen. */
async function rewriteAutomations(db: D1Database, from: TagRow, to: TagRow, now: string): Promise<void> {
  const rows = await db.prepare(`SELECT id, definition FROM automations`).all<{ id: string; definition: string }>();
  for (const r of rows.results) {
    let def: { steps?: unknown };
    try {
      def = JSON.parse(r.definition) as { steps?: unknown };
    } catch {
      continue;
    }
    const changed = walkSteps(def.steps, (o) => {
      let c = false;
      if (o.type === "tag" && o.tag === from.name) {
        o.tag = to.name;
        c = true;
      }
      if (o.type === "condition" && Array.isArray(o.rules))
        for (const rule of o.rules as { field?: string; values?: string[] }[])
          if (rule.field === "tag" && rule.values?.includes(from.id)) {
            rule.values = [...new Set(rule.values.map((v) => (v === from.id ? to.id : v)))];
            c = true;
          }
      return c;
    });
    if (changed) await db.prepare(`UPDATE automations SET definition = ?, updated_at = ? WHERE id = ?`).bind(JSON.stringify(def), now, r.id).run();
  }
}

export function tagRoutes() {
  const app = new Hono<AppEnv>();
  const findByName = (db: D1Database, name: string) => db.prepare(`SELECT id, name FROM tags WHERE lower(name) = lower(?)`).bind(name).first<TagRow>();

  app.get("/", async (c) => {
    const rows = await c.env.DB.prepare(
      `SELECT t.id, t.name, t.created_at, (SELECT COUNT(*) FROM contact_tags ct WHERE ct.tag_id = t.id) AS contacts
       FROM tags t WHERE substr(t.name, 1, ?) <> ? ORDER BY t.name COLLATE NOCASE`,
    )
      .bind(INTEREST_PREFIX.length, INTEREST_PREFIX)
      .all<{ id: string; name: string; created_at: string; contacts: number }>();
    return c.json({ items: rows.results, max: MAX_TAG_LENGTH });
  });

  app.post("/", async (c) => {
    const body = await c.req.json<{ name?: unknown }>().catch(() => ({}) as { name?: unknown });
    const name = cleanTagName(body.name);
    if (!name) return c.json({ error: "invalid_name" }, 400);
    const existing = await findByName(c.env.DB, name);
    if (existing) return c.json({ error: "duplicate", existing }, 409);
    const id = newId();
    await c.env.DB.prepare(`INSERT INTO tags (id, name, created_at) VALUES (?, ?, ?)`).bind(id, name, new Date().toISOString()).run();
    return c.json({ id, name }, 201);
  });

  /** Umbenennen; gibt es den Namen schon, werden beide Merkmale mit merge=true zusammengeführt. */
  app.put("/:id", async (c) => {
    const db = c.env.DB;
    const tag = await db.prepare(`SELECT id, name FROM tags WHERE id = ?`).bind(c.req.param("id")).first<TagRow>();
    if (!tag || tag.name.startsWith(INTEREST_PREFIX)) return c.json({ error: "not_found" }, 404);
    const body = await c.req.json<{ name?: unknown; merge?: unknown }>().catch(() => ({}) as { name?: unknown; merge?: unknown });
    const name = cleanTagName(body.name);
    if (!name) return c.json({ error: "invalid_name" }, 400);
    const now = new Date().toISOString();
    const other = await findByName(db, name);
    if (other && other.id !== tag.id) {
      if (body.merge !== true) return c.json({ error: "exists", existing: other }, 409);
      await db.batch([
        db.prepare(`INSERT OR IGNORE INTO contact_tags (contact_id, tag_id, created_at) SELECT contact_id, ?, created_at FROM contact_tags WHERE tag_id = ?`).bind(other.id, tag.id),
        db.prepare(`DELETE FROM tags WHERE id = ?`).bind(tag.id),
      ]);
      await rewriteAutomations(db, tag, other, now);
      return c.json({ ok: true, merged: true, id: other.id, name: other.name });
    }
    await db.prepare(`UPDATE tags SET name = ? WHERE id = ?`).bind(name, tag.id).run();
    await rewriteAutomations(db, tag, { id: tag.id, name }, now);
    return c.json({ ok: true, merged: false, id: tag.id, name });
  });

  /** Löschen nimmt das Merkmal allen Kontakten weg; nicht möglich, solange eine Automation es verwendet. */
  app.delete("/:id", async (c) => {
    const db = c.env.DB;
    const tag = await db.prepare(`SELECT id, name FROM tags WHERE id = ?`).bind(c.req.param("id")).first<TagRow>();
    if (!tag || tag.name.startsWith(INTEREST_PREFIX)) return c.json({ error: "not_found" }, 404);
    const uses = await automationUses(db, tag);
    if (uses.length) return c.json({ error: "in_use", automations: uses }, 409);
    await db.prepare(`DELETE FROM tags WHERE id = ?`).bind(tag.id).run();
    return c.json({ ok: true });
  });

  return app;
}
