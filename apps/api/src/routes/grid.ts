import { Hono } from "hono";
import { germanPostalCode } from "../enrichment/engine.js";
import { contactGridInfo } from "../enrichment/grid.js";
import { newId } from "../lib/ids.js";
import type { AppEnv } from "../types.js";

/** Einstellungen → Netzbetreiber: Zuordnung aus dem Marktstammdatenregister + eigene Angaben des Teams. */
export const GRID_ATTRIBUTION =
  "Netzbetreiber-Daten: Marktstammdatenregister der Bundesnetzagentur (www.marktstammdatenregister.de), Datenlizenz Deutschland – Namensnennung – Version 2.0";

const NOTE_LIMITS = { contact_name: 120, email: 200, phone: 60, portal_url: 300, notes: 2000 } as const;
type NoteField = keyof typeof NOTE_LIMITS;
const MASTR_ID = /^SNB\d{6,20}$/;

function cleanNotes(body: Record<string, unknown>): Record<NoteField, string | null> | string {
  const out = {} as Record<NoteField, string | null>;
  for (const k of Object.keys(NOTE_LIMITS) as NoteField[]) {
    const v = typeof body[k] === "string" ? (body[k] as string).trim() : "";
    if (v.length > NOTE_LIMITS[k]) return `too_long:${k}`;
    out[k] = v || null;
  }
  if (out.portal_url && !/^https:\/\/[^\s]+$/i.test(out.portal_url)) return "invalid_url";
  if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) return "invalid_email";
  return out;
}

export function gridRoutes() {
  const app = new Hono<AppEnv>();

  app.get("/", async (c) => {
    const db = c.env.DB;
    const [meta, counts, operators] = await Promise.all([
      db.prepare(`SELECT value FROM settings WHERE key = 'grid_data'`).first<{ value: string }>(),
      db
        .prepare(
          `SELECT SUM(CASE WHEN postal_code IS NOT NULL AND postal_code <> '' THEN 1 ELSE 0 END) AS with_plz,
                  SUM(CASE WHEN grid_operator_id IS NOT NULL THEN 1 ELSE 0 END) AS assigned,
                  SUM(CASE WHEN grid_operator_manual = 1 THEN 1 ELSE 0 END) AS manual,
                  SUM(CASE WHEN grid_operator_manual = 0 AND grid_operator_share < 80 THEN 1 ELSE 0 END) AS unsure
           FROM contacts`,
        )
        .first<Record<string, number | null>>(),
      db
        .prepare(
          `SELECT c.grid_operator_id AS mastr_id, coalesce(g.name, c.grid_operator_id) AS name, g.city, g.website, g.portal_url, g.active,
                  COUNT(*) AS contacts,
                  SUM(CASE WHEN c.status = 'subscribed' THEN 1 ELSE 0 END) AS subscribed,
                  SUM(CASE WHEN c.lifecycle_stage = 'customer' THEN 1 ELSE 0 END) AS customers,
                  SUM(CASE WHEN c.grid_operator_manual = 0 AND c.grid_operator_share < 80 THEN 1 ELSE 0 END) AS unsure,
                  n.contact_name AS note_contact_name, n.email AS note_email, n.phone AS note_phone, n.portal_url AS note_portal_url, n.notes AS note_notes,
                  n.updated_at AS note_updated_at, n.updated_by AS note_updated_by
           FROM contacts c
           LEFT JOIN grid_operators g ON g.mastr_id = c.grid_operator_id
           LEFT JOIN grid_operator_notes n ON n.mastr_id = c.grid_operator_id
           WHERE c.grid_operator_id IS NOT NULL
           GROUP BY c.grid_operator_id ORDER BY contacts DESC, name LIMIT 100`,
        )
        .all(),
    ]);
    let data: unknown = null;
    try {
      data = meta ? JSON.parse(meta.value) : null;
    } catch {
      data = null;
    }
    return c.json({
      data,
      counts: Object.fromEntries(Object.entries(counts ?? {}).map(([k, v]) => [k, v ?? 0])),
      operators: operators.results,
      attribution: GRID_ATTRIBUTION,
    });
  });

  /** Suche für die Handzuordnung: zuerst Netzbetreiber der PLZ, dann Treffer im Namen. */
  app.get("/search", async (c) => {
    const db = c.env.DB;
    const q = (c.req.query("q") ?? "").trim().slice(0, 60);
    const plz = /^\d{5}$/.test(c.req.query("plz") ?? "") ? c.req.query("plz")! : "";
    const [inPlz, byName] = await Promise.all([
      plz
        ? db
            .prepare(
              `SELECT g.mastr_id, g.name, g.city, p.share FROM postal_grid_operators p JOIN grid_operators g ON g.mastr_id = p.mastr_id
               WHERE p.plz = ? AND p.place_key = '' ORDER BY p.share DESC`,
            )
            .bind(plz)
            .all<{ mastr_id: string; name: string; city: string | null; share: number }>()
        : Promise.resolve({ results: [] as { mastr_id: string; name: string; city: string | null; share: number }[] }),
      q.length >= 2
        ? db
            .prepare(
              `SELECT mastr_id, name, city, NULL AS share FROM grid_operators
               WHERE instr(lower(name), lower(?)) > 0 OR instr(lower(coalesce(city, '')), lower(?)) > 0 OR mastr_id = upper(?)
               ORDER BY active DESC, solar_units DESC LIMIT 20`,
            )
            .bind(q, q, q)
            .all<{ mastr_id: string; name: string; city: string | null; share: number | null }>()
        : Promise.resolve({ results: [] as { mastr_id: string; name: string; city: string | null; share: number | null }[] }),
    ]);
    const seen = new Set<string>();
    const items = [...inPlz.results, ...byName.results].filter((x) => (seen.has(x.mastr_id) ? false : (seen.add(x.mastr_id), true)));
    return c.json({ items });
  });

  /** Eigene Angaben je Netzbetreiber (Ansprechpartner, Anmeldeportal …). */
  app.put("/operators/:id/notes", async (c) => {
    const id = c.req.param("id");
    if (!MASTR_ID.test(id)) return c.json({ error: "invalid_operator" }, 400);
    const known = await c.env.DB.prepare(`SELECT 1 FROM grid_operators WHERE mastr_id = ?`).bind(id).first();
    if (!known) return c.json({ error: "unknown_operator" }, 404);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const n = cleanNotes(body);
    if (typeof n === "string") return c.json({ error: n }, 400);
    const iso = new Date().toISOString();
    const by = c.get("user").email;
    if (Object.values(n).every((v) => v === null)) {
      await c.env.DB.prepare(`DELETE FROM grid_operator_notes WHERE mastr_id = ?`).bind(id).run();
    } else {
      await c.env.DB.prepare(
        `INSERT INTO grid_operator_notes (mastr_id, contact_name, email, phone, portal_url, notes, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (mastr_id) DO UPDATE SET contact_name = excluded.contact_name, email = excluded.email, phone = excluded.phone,
           portal_url = excluded.portal_url, notes = excluded.notes, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      )
        .bind(id, n.contact_name, n.email, n.phone, n.portal_url, n.notes, iso, by)
        .run();
    }
    return c.json({ ok: true });
  });

  /** Netzbetreiber eines Kontakts von Hand setzen ({mastrId}) oder zurück auf automatisch ({mastrId: null}). */
  app.put("/contacts/:id", async (c) => {
    const db = c.env.DB;
    const id = c.req.param("id");
    const body = await c.req.json<{ mastrId?: unknown }>().catch(() => ({}) as { mastrId?: unknown });
    const contact = await db.prepare(`SELECT id FROM contacts WHERE id = ?`).bind(id).first();
    if (!contact) return c.json({ error: "not_found" }, 404);
    const iso = new Date().toISOString();
    if (body.mastrId === null) {
      // Zurück auf automatisch: Anreicherung ordnet im nächsten Takt neu zu.
      await db.prepare(`UPDATE contacts SET grid_operator_manual = 0, grid_operator_id = NULL, grid_operator_share = NULL, enriched_at = NULL WHERE id = ?`).bind(id).run();
    } else {
      const mid = typeof body.mastrId === "string" ? body.mastrId.trim() : "";
      if (!MASTR_ID.test(mid)) return c.json({ error: "invalid_operator" }, 400);
      const known = await db.prepare(`SELECT 1 FROM grid_operators WHERE mastr_id = ?`).bind(mid).first();
      if (!known) return c.json({ error: "unknown_operator" }, 404);
      await db.batch([
        db.prepare(`UPDATE contacts SET grid_operator_manual = 1, grid_operator_id = ?, grid_operator_share = NULL WHERE id = ?`).bind(mid, id),
        db
          .prepare(`INSERT INTO events (id, type, contact_id, data, occurred_at, created_at) VALUES (?, 'contact.grid_operator_set', ?, ?, ?, ?)`)
          .bind(newId(), id, JSON.stringify({ mastrId: mid, by: c.get("user").email }), iso, iso),
      ]);
    }
    const row = await db
      .prepare(`SELECT grid_operator_id, grid_operator_share, grid_operator_manual, postal_code, city, country FROM contacts WHERE id = ?`)
      .bind(id)
      .first<{ grid_operator_id: string | null; grid_operator_share: number | null; grid_operator_manual: number; postal_code: string | null; city: string | null; country: string | null }>();
    return c.json({ grid: await contactGridInfo(db, { ...row!, plz: germanPostalCode(row!.postal_code, row!.country) }) });
  });

  return app;
}
