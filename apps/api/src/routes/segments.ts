import { DISTANCE_OPTIONS, EEG_END_LABEL, EEG_END_OPTIONS, MARKET_EEG_OPTIONS, MARKET_STORAGE_OPTIONS, DRIVE_TIME_OPTIONS, ACTIVE_WITHIN, EMAIL_TYPE_LABEL, EMAIL_TYPES, FIRST_CHANNEL_LABEL, FIRST_CHANNELS, LIFECYCLE_LABEL, LIFECYCLE_STAGES, PHONE_TYPE_LABEL, PHONE_TYPES, ENERGY_FACTORS, ENERGY_TYPES, NPS_CATEGORIES, NPS_CATEGORY_LABEL } from "@pv/shared";
import { Hono } from "hono";
import {
  allRules,
  customFieldId,
  isCustomFieldRef,
  normalizeSegment,
  SEGMENT_FIELDS,
  SEGMENT_LIMITS,
  segmentRefs,
  type SegmentDefinition,
  type SegmentField,
  type SegmentRule,
} from "@pv/shared";
import { loadCustomFields } from "../custom-fields/store.js";
import { newId } from "../lib/ids.js";
import {
  countRecipients,
  definitionItemsSql,
  loadSegmentContext,
  loadSegmentRefs,
  RECIPIENT_BASE,
  sampleRecipients,
  segmentRuleSql,
  segmentWhere,
  SegmentTooComplexError,
  type SegmentRefs,
} from "../segments/query.js";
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

/** Führt die Verweise bis zur Tiefe SEGMENT_LIMITS.refDepth aus und meldet, ob `selfId` darin vorkommt (Kreis). */
function refersTo(def: SegmentDefinition, refs: SegmentRefs, selfId: string): boolean {
  const seen = new Set<string>();
  const walk = (d: SegmentDefinition): boolean =>
    segmentRefs(d).some((id) => {
      if (id === selfId) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      const r = refs.get(id);
      return r ? walk(r) : false;
    });
  return walk(def);
}

/** Zahlen-Wertebereich eines Feldes unter den Abonnenten (für den Hinweis „Werte im Bestand“). */
const NUMBER_RANGE_EXPR: Partial<Record<SegmentField, string>> = {
  distance_km: "c.distance_km",
  drive_min: "c.drive_min",
  plant_kwp: "c.plant_kwp",
  plant_storage_kwh: "c.plant_storage_kwh",
  plant_year: "CAST(substr(c.plant_commissioned, 1, 4) AS INTEGER)",
  eeg_end_year: "(CAST(substr(c.plant_commissioned, 1, 4) AS INTEGER) + 20)",
  score: "c.score",
};

export function segmentRoutes() {
  const app = new Hono<AppEnv>();

  /** Auswahllisten für den Regel-Baukasten. */
  app.get("/options", async (c) => {
    const db = c.env.DB;
    const [lookups, tags, sources, leadSources, districts, gridOps, segments] = await Promise.all([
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
      db.prepare(`SELECT id, name FROM segments ORDER BY name COLLATE NOCASE`).all<{ id: string; name: string }>(),
    ]);
    const custom = [...(await loadCustomFields(db)).values()];
    // Auswahlwerte eigener Felder unter "cf:<ID>" (Auswahl: Werte, berechnet: Stufen).
    const customOptions = Object.fromEntries(
      custom
        .filter((f) => f.type === "select" || f.type === "calc")
        .map((f) => [`cf:${f.id}`, (f.type === "calc" ? (f.calc?.bands ?? []).map((b) => b.label) : f.options).map((o) => ({ id: o, name: o }))]),
    );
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
      nps_category: [...NPS_CATEGORIES.map((id) => ({ id, name: NPS_CATEGORY_LABEL[id] })), { id: "none", name: "noch keine Antwort" }],
      energy_type: [...ENERGY_FACTORS.map((id) => ({ id, name: `${id} – ${ENERGY_TYPES[id].name.replace(/^Der /, "")}` })), { id: "none", name: "ohne Typ / nicht ausgefüllt" }],
      distance: DISTANCE_OPTIONS.map((id) => ({ id, name: `${id} km` })),
      drive_time: DRIVE_TIME_OPTIONS.map((id) => ({ id, name: `${id} Minuten` })),
      district: districts.results.map((d) => ({ id: d.id, name: `${d.name} (${d.n})` })),
      eeg_end: EEG_END_OPTIONS.map((id) => ({ id, name: EEG_END_LABEL[id] })),
      market_storage_rate: MARKET_STORAGE_OPTIONS.map((id) => ({ id, name: `${id} %` })),
      market_eeg: MARKET_EEG_OPTIONS.map((id) => ({ id, name: `mindestens ${id}` })),
      grid_operator: gridOps.results.map((d) => ({ id: d.id, name: `${d.name} (${d.n})` })),
      phone_type: PHONE_TYPES.map((id) => ({ id, name: PHONE_TYPE_LABEL[id] })),
      in_segment: segments.results,
      ...customOptions,
      customFields: custom,
    });
  });

  /**
   * Anzahl Abonnenten je Wert eines Feldes (Knöpfe „Wärmepumpe 254“) bzw. Wertebereich bei Zahlenfeldern.
   * `values` = die angebotenen Werte (höchstens 60), gezählt mit derselben Regel wie beim Versand.
   */
  app.post("/values", async (c) => {
    const body = await c.req.json<{ field?: unknown; values?: unknown }>().catch(() => null);
    const db = c.env.DB;
    if (typeof body?.field === "string" && isCustomFieldRef(body.field)) {
      const fields = await loadCustomFields(db);
      const f = fields.get(customFieldId(body.field));
      if (!f) return c.json({ error: "invalid_field" }, 400);
      if (f.type === "number" || f.type === "date") {
        const col = f.type === "number" ? "v.num" : "v.value";
        const r = await db
          .prepare(
            `SELECT MIN(${col}) AS min, MAX(${col}) AS max, COUNT(*) AS n FROM contacts c JOIN contact_field_values v ON v.contact_id = c.id AND v.field_id = ?
             WHERE ${RECIPIENT_BASE}`,
          )
          .bind(f.id)
          .first<{ min: number | string | null; max: number | string | null; n: number }>();
        return c.json({ range: { min: r?.min ?? null, max: r?.max ?? null, withValue: r?.n ?? 0 } });
      }
      if (f.type !== "select" && f.type !== "calc") return c.json({ counts: {} });
      const values = (f.type === "calc" ? (f.calc?.bands ?? []).map((b) => b.label) : f.options).slice(0, 60);
      if (!values.length) return c.json({ counts: {} });
      const stmts = values.map((v) => {
        const r = segmentRuleSql({ field: `cf:${f.id}`, op: "any", values: [v] }, { fields });
        return db.prepare(`SELECT COUNT(*) AS n FROM contacts c WHERE ${RECIPIENT_BASE} AND (${r.sql})`).bind(...r.params);
      });
      const res = await db.batch<{ n: number }>(stmts);
      return c.json({ counts: Object.fromEntries(values.map((v, i) => [v, res[i]?.results[0]?.n ?? 0])) });
    }
    const field = typeof body?.field === "string" && body.field in SEGMENT_FIELDS ? (body.field as SegmentField) : null;
    if (!field) return c.json({ error: "invalid_field" }, 400);
    const meta = SEGMENT_FIELDS[field];
    if (meta.kind === "number") {
      const expr = NUMBER_RANGE_EXPR[field]!;
      const r = await db
        .prepare(`SELECT MIN(${expr}) AS min, MAX(${expr}) AS max, COUNT(${expr}) AS n FROM contacts c WHERE ${RECIPIENT_BASE}`)
        .first<{ min: number | null; max: number | null; n: number }>();
      return c.json({ range: { min: r?.min ?? null, max: r?.max ?? null, withValue: r?.n ?? 0 } });
    }
    if (meta.kind !== "options") return c.json({ counts: {} });
    const values = Array.isArray(body?.values) ? [...new Set(body.values.filter((x): x is string => typeof x === "string" && x.length <= 100))].slice(0, 60) : [];
    if (!values.length) return c.json({ counts: {} });
    const stmts = values.map((v) => {
      const r = segmentRuleSql({ field, op: "any", values: [v] });
      return db.prepare(`SELECT COUNT(*) AS n FROM contacts c WHERE ${RECIPIENT_BASE} AND (${r.sql})`).bind(...r.params);
    });
    const res = await db.batch<{ n: number }>(stmts);
    return c.json({ counts: Object.fromEntries(values.map((v, i) => [v, res[i]?.results[0]?.n ?? 0])) });
  });

  /**
   * Auswertung einer (noch nicht gespeicherten) Definition: Gesamtzahl, Zählung je Zeile
   * (`alone` = erfüllen diese Zeile, `after` = übrig nach dieser Zeile bei „alle“) und Beispiele mit ✓/✗ je Regel.
   */
  app.post("/analyze", async (c) => {
    const body = await c.req.json<{ definition?: unknown; id?: unknown }>().catch(() => null);
    const def = normalizeSegment(body?.definition);
    const selfId = typeof body?.id === "string" ? body.id : "";
    const db = c.env.DB;
    try {
      const ctx = await loadSegmentContext(db, def);
      const refs = ctx.refs ?? new Map();
      if (selfId && refersTo(def, refs, selfId)) return c.json({ error: "segment_cycle" }, 400);
      const where = segmentWhere(def, ctx);
      const items = definitionItemsSql(def, ctx);
      const count = (sql: string, params: unknown[]) => db.prepare(`SELECT COUNT(*) AS n FROM contacts c WHERE ${sql}`).bind(...params);
      const stmts = [count(RECIPIENT_BASE, []), count(where.sql, where.params)];
      for (const it of items) stmts.push(count(`${RECIPIENT_BASE} AND (${it.sql})`, it.params));
      if (def.match === "all")
        for (let i = 0; i < items.length; i++) {
          const head = items.slice(0, i + 1);
          stmts.push(count(`${RECIPIENT_BASE} AND ${head.map((h) => `(${h.sql})`).join(" AND ")}`, head.flatMap((h) => h.params)));
        }
      const res = await db.batch<{ n: number }>(stmts);
      const n = (i: number) => res[i]?.results[0]?.n ?? 0;
      const all = n(0);
      const total = n(1);
      const rows = items.map((_, i) => ({ alone: n(2 + i), after: def.match === "all" ? n(2 + items.length + i) : null }));

      // Beispiele: je Regel ✓/✗ (eine Abfrage; bei sehr vielen Werten ohne ✓/✗).
      const sample = await sampleRecipients(db, def, 10, ctx);
      const leaves = allRules(def).map((r: SegmentRule) => segmentRuleSql(r, ctx));
      let checks: Record<string, boolean[]> = {};
      const leafParams = leaves.flatMap((l) => l.params);
      if (sample.length && leaves.length && leafParams.length + sample.length <= 95) {
        const cols = leaves.map((l, i) => `CASE WHEN (${l.sql}) THEN 1 ELSE 0 END AS k${i}`).join(", ");
        const r = await db
          .prepare(`SELECT c.id, ${cols} FROM contacts c WHERE c.id IN (${sample.map(() => "?").join(", ")})`)
          .bind(...leafParams, ...sample.map((x) => x.id))
          .all<Record<string, unknown>>();
        checks = Object.fromEntries(r.results.map((row) => [String(row.id), leaves.map((_, i) => row[`k${i}`] === 1)]));
      }
      return c.json({ all, total, items: rows, sample: sample.map((s) => ({ ...s, checks: checks[s.id] ?? null })), definition: def });
    } catch (e) {
      if (e instanceof SegmentTooComplexError) return c.json({ error: "segment_too_complex" }, 400);
      throw e;
    }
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
    if (refersTo(b.definition, await loadSegmentRefs(c.env.DB, b.definition), c.req.param("id"))) return c.json({ error: "segment_cycle" }, 400);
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
    const referenced = await db
      .prepare(`SELECT name FROM segments WHERE id <> ? AND instr(definition, ?) > 0 LIMIT 3`)
      .bind(id, `"${id}"`)
      .all<{ name: string }>();
    if (referenced.results.length) return c.json({ error: "segment_referenced", segments: referenced.results.map((r) => r.name) }, 409);
    // Auslöser von Automationen („Kommt neu in Zielgruppe“, Stichtag „nur Zielgruppe“).
    const autos = await db
      .prepare(`SELECT name FROM automations WHERE status <> 'archived' AND (instr(trigger_config, ?) > 0 OR instr(definition, ?) > 0) LIMIT 3`)
      .bind(`"${id}"`, `"${id}"`)
      .all<{ name: string }>();
    if (autos.results.length) return c.json({ error: "segment_referenced", segments: autos.results.map((r) => `Automation „${r.name}“`) }, 409);
    // Entwürfe, die diese Zielgruppe nutzen, gehen zurück auf „alle Abonnenten“.
    await db.batch([
      db.prepare(`UPDATE campaigns SET segment_id = NULL WHERE segment_id = ? AND status = 'draft'`).bind(id),
      db.prepare(`DELETE FROM segments WHERE id = ?`).bind(id),
    ]);
    return c.json({ ok: true });
  });

  return app;
}
