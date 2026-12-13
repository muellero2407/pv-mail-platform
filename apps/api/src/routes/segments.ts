import { DISTANCE_OPTIONS, EEG_END_LABEL, EEG_END_OPTIONS, MARKET_EEG_OPTIONS, MARKET_STORAGE_OPTIONS, DRIVE_TIME_OPTIONS, ACTIVE_WITHIN, EMAIL_TYPE_LABEL, EMAIL_TYPES, FIRST_CHANNEL_LABEL, FIRST_CHANNELS, LIFECYCLE_LABEL, LIFECYCLE_STAGES, PHONE_TYPE_LABEL, PHONE_TYPES } from "@pv/shared";
import { Hono } from "hono";
import { normalizeSegment, SEGMENT_LIMITS, type SegmentDefinition } from "@pv/shared";
import { newId } from "../lib/ids.js";
import { countRecipients, sampleRecipients, SegmentTooComplexError } from "../segments/query.js";
import type { AppEnv } from "../types.js";

const CONTACT_TYPES = [
  { id: "customer", name: "Kunde / Person" },
  { id: "contact", name: "Kontakt" },
  { id: "representative", name: "Ansprechpartner (Firma)" },
];
const SOURCE_LABEL: Record<string, string> = {
  photovate: "Photovate",
  hubspot: "HubSpot-Import",
  landingpage: "Website-Anfrage",
  newsletter_form: "Newsletter-Formular",
  form: "Newsletter-Formular",
  google_ads: "Google Ads",
  meta_ads: "Meta (Facebook/Instagram)",
  manual: "manuell",
  import: "Import",
};

export function parseDefinition(json: string | null): SegmentDefinition {
  try {
    return normalizeSegment(json ? JSON.parse(json) : null);
  } catch {
    return normalizeSegment(null);
  }
}

/** Zählt sicher (zu komplexe Regeln → null statt Fehler). */
async function safeCount(db: D1Database, def: SegmentDefinition | null): Promise<number | null> {
  try {
    return await countRecipients(db, def);
  } catch (e) {
    if (e instanceof SegmentTooComplexError) return null;
    throw e;
  }
}

export function segmentRoutes() {
  const app = new Hono<AppEnv>();

  /** Auswahllisten für den Regel-Baukasten. */
  app.get("/options", async (c) => {
    const db = c.env.DB;
    const [lookups, tags, sources, leadSources, districts, gridOps] = await Promise.all([
      db.prepare(`SELECT kind, external_id AS id, name FROM crm_lookups WHERE system = 'photovate' ORDER BY name COLLATE NOCASE`).all<{
        kind: string;
        id: string;
        name: string;
      }>(),
      db.prepare(`SELECT id, name FROM tags ORDER BY name COLLATE NOCASE`).all<{ id: string; name: string }>(),
      db.prepare(`SELECT DISTINCT source FROM contacts WHERE source IS NOT NULL AND source <> '' ORDER BY source`).all<{ source: string }>(),
      db.prepare(`SELECT DISTINCT source FROM leads WHERE is_test = 0 ORDER BY source`).all<{ source: string }>(),
      db
        .prepare(
          `SELECT geo_district_code AS id, geo_district AS name, COUNT(*) AS n FROM contacts
           WHERE geo_district_code IS NOT NULL GROUP BY geo_district_code ORDER BY n DESC, name LIMIT 200`,
        )
        .all<{ id: string; name: string; n: number }>(),
      db
        .prepare(
          `SELECT c.grid_operator_id AS id, coalesce(g.name, c.grid_operator_id) AS name, COUNT(*) AS n FROM contacts c
           LEFT JOIN grid_operators g ON g.mastr_id = c.grid_operator_id
           WHERE c.grid_operator_id IS NOT NULL GROUP BY c.grid_operator_id ORDER BY n DESC, name LIMIT 200`,
        )
        .all<{ id: string; name: string; n: number }>(),
    ]);
    const of = (kind: string) => lookups.results.filter((l) => l.kind === kind).map(({ id, name }) => ({ id, name }));
    const label = (s: string) => ({ id: s, name: SOURCE_LABEL[s] ?? s });
    return c.json({
      contact_type: CONTACT_TYPES,
      // Photovate liefert Tags am Kontakt als Namen.
      crm_tag: of("tag").map((t) => ({ id: t.name, name: t.name })),
      tag: tags.results,
      deal_status: of("deal_status"),
      project_type: of("project_type"),
      source: sources.results.map((r) => label(r.source)),
      lead_source: leadSources.results.map((r) => label(r.source)),
      score_level: [
        { id: "hot", name: "heiß" },
        { id: "warm", name: "warm" },
        { id: "cold", name: "kalt" },
      ],
      lifecycle_stage: LIFECYCLE_STAGES.map((id) => ({ id, name: LIFECYCLE_LABEL[id] })),
      first_channel: FIRST_CHANNELS.map((id) => ({ id, name: FIRST_CHANNEL_LABEL[id] })),
      active_within: ACTIVE_WITHIN.map((id) => ({ id, name: `${id} Tagen` })),
      email_type: EMAIL_TYPES.map((id) => ({ id, name: EMAIL_TYPE_LABEL[id] })),
      distance: DISTANCE_OPTIONS.map((id) => ({ id, name: `${id} km` })),
      drive_time: DRIVE_TIME_OPTIONS.map((id) => ({ id, name: `${id} Minuten` })),
      district: districts.results.map((d) => ({ id: d.id, name: `${d.name} (${d.n})` })),
      eeg_end: EEG_END_OPTIONS.map((id) => ({ id, name: EEG_END_LABEL[id] })),
      market_storage_rate: MARKET_STORAGE_OPTIONS.map((id) => ({ id, name: `${id} %` })),
      market_eeg: MARKET_EEG_OPTIONS.map((id) => ({ id, name: `mindestens ${id}` })),
      grid_operator: gridOps.results.map((d) => ({ id: d.id, name: `${d.name} (${d.n})` })),
      phone_type: PHONE_TYPES.map((id) => ({ id, name: PHONE_TYPE_LABEL[id] })),
    });
  });

  app.get("/", async (c) => {
    const db = c.env.DB;
    const rows = await db
      .prepare(
        `SELECT s.id, s.name, s.definition, s.updated_at,
                (SELECT COUNT(*) FROM campaigns k WHERE k.segment_id = s.id) AS campaigns
         FROM segments s ORDER BY s.name COLLATE NOCASE`,
      )
      .all<{ id: string; name: string; definition: string; updated_at: string; campaigns: number }>();
    const items = [];
    for (const r of rows.results) {
      const definition = parseDefinition(r.definition);
      items.push({ id: r.id, name: r.name, definition, updated_at: r.updated_at, campaigns: r.campaigns, count: await safeCount(db, definition) });
    }
    return c.json({ items, allSubscribers: await countRecipients(db, null) });
  });

  /** Vorschau: Anzahl + Beispiel-Empfänger für eine (noch nicht gespeicherte) Definition. */
  app.post("/preview", async (c) => {
    const body = await c.req.json<{ definition?: unknown }>().catch(() => null);
    const def = normalizeSegment(body?.definition);
    try {
      const [count, sample, all] = await Promise.all([countRecipients(c.env.DB, def), sampleRecipients(c.env.DB, def, 10), countRecipients(c.env.DB, null)]);
      return c.json({ count, sample, allSubscribers: all, definition: def });
    } catch (e) {
      if (e instanceof SegmentTooComplexError) return c.json({ error: "segment_too_complex" }, 400);
      throw e;
    }
  });

  const readBody = async (c: { req: { json: <T>() => Promise<T> } }) => {
    const body = await c.req.json<{ name?: unknown; definition?: unknown }>().catch(() => null);
    if (!body) return null;
    const name = typeof body.name === "string" ? body.name.trim().slice(0, SEGMENT_LIMITS.nameLength) : "";
    return { name, definition: normalizeSegment(body.definition) };
  };

  app.post("/", async (c) => {
    const b = await readBody(c);
    if (!b) return c.json({ error: "invalid_json" }, 400);
    if (!b.name) return c.json({ error: "name_missing" }, 400);
    if ((await safeCount(c.env.DB, b.definition)) === null) return c.json({ error: "segment_too_complex" }, 400);
    const id = newId();
    const now = new Date().toISOString();
    await c.env.DB.prepare(`INSERT INTO segments (id, name, definition, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`)
      .bind(id, b.name, JSON.stringify(b.definition), now, now)
      .run();
    return c.json({ id }, 201);
  });

  app.get("/:id", async (c) => {
    const row = await c.env.DB.prepare(`SELECT id, name, definition, updated_at FROM segments WHERE id = ?`)
      .bind(c.req.param("id"))
      .first<{ id: string; name: string; definition: string; updated_at: string }>();
    if (!row) return c.json({ error: "not_found" }, 404);
    return c.json({ id: row.id, name: row.name, definition: parseDefinition(row.definition), updated_at: row.updated_at });
  });

  app.put("/:id", async (c) => {
    const b = await readBody(c);
    if (!b) return c.json({ error: "invalid_json" }, 400);
    if (!b.name) return c.json({ error: "name_missing" }, 400);
    if ((await safeCount(c.env.DB, b.definition)) === null) return c.json({ error: "segment_too_complex" }, 400);
    const r = await c.env.DB.prepare(`UPDATE segments SET name = ?, definition = ?, updated_at = ? WHERE id = ?`)
      .bind(b.name, JSON.stringify(b.definition), new Date().toISOString(), c.req.param("id"))
      .run();
    if (!r.meta.changes) return c.json({ error: "not_found" }, 404);
    return c.json({ ok: true });
  });

  app.delete("/:id", async (c) => {
    const db = c.env.DB;
    const id = c.req.param("id");
    const used = await db
      .prepare(`SELECT COUNT(*) AS n FROM campaigns WHERE segment_id = ? AND status <> 'draft'`)
      .bind(id)
      .first<{ n: number }>();
    if ((used?.n ?? 0) > 0) return c.json({ error: "segment_in_use" }, 409);
    // Entwürfe, die diese Zielgruppe nutzen, gehen zurück auf „alle Abonnenten“.
    await db.batch([
      db.prepare(`UPDATE campaigns SET segment_id = NULL WHERE segment_id = ? AND status = 'draft'`).bind(id),
      db.prepare(`DELETE FROM segments WHERE id = ?`).bind(id),
    ]);
    return c.json({ ok: true });
  });

  return app;
}
