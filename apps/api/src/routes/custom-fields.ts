import { Hono } from "hono";
import { CALC_SOURCES, CUSTOM_FIELD_LIMITS, customFieldConfig, normalizeCustomField, SEGMENT_FIELDS, type CustomField, type SegmentField } from "@pv/shared";
import { contactFieldValues, fieldWriteStmts, loadCustomFields, prepareFieldWrites, setContactFields, type FieldWrite } from "../custom-fields/store.js";
import { insertEventStmt } from "../lib/events.js";
import { newId } from "../lib/ids.js";
import type { AppEnv } from "../types.js";

/**
 * Einstellungen → Eigene Felder (Anlegen/Ändern/Löschen), Werte je Kontakt und CSV-Import.
 * Typ und Platzhalter-Name sind nach dem Anlegen fest; Löschen entfernt alle Werte.
 */
const IMPORT_ROWS = 200;

async function usage(db: D1Database, id: string): Promise<string[]> {
  const needle = id;
  const [segs, autos, calcs] = await db.batch<{ name: string }>([
    db.prepare(`SELECT name FROM segments WHERE instr(definition, ?) > 0 LIMIT 5`).bind(`cf:${needle}`),
    db.prepare(`SELECT name FROM automations WHERE status <> 'archived' AND (instr(definition, ?) > 0 OR instr(trigger_config, ?) > 0) LIMIT 5`).bind(needle, needle),
    db.prepare(`SELECT label AS name FROM custom_fields WHERE id <> ? AND instr(config, ?) > 0 LIMIT 5`).bind(id, `cf:${needle}`),
  ]);
  return [
    ...(segs?.results ?? []).map((r) => `Zielgruppe „${r.name}“`),
    ...(autos?.results ?? []).map((r) => `Automation „${r.name}“`),
    ...(calcs?.results ?? []).map((r) => `berechnetes Feld „${r.name}“`),
  ];
}

const numberFieldIds = (fields: Map<string, CustomField>) => [...fields.values()].filter((f) => f.type === "number").map((f) => f.id);

export function customFieldRoutes() {
  const app = new Hono<AppEnv>();

  app.get("/", async (c) => {
    const db = c.env.DB;
    const fields = await loadCustomFields(db);
    const counts = await db.prepare(`SELECT field_id, COUNT(*) AS n FROM contact_field_values GROUP BY field_id`).all<{ field_id: string; n: number }>();
    const n = new Map(counts.results.map((r) => [r.field_id, r.n]));
    return c.json({
      fields: [...fields.values()].map((f) => ({ ...f, count: f.type === "calc" ? null : (n.get(f.id) ?? 0) })),
      sources: CALC_SOURCES.map((id) => ({ id, label: SEGMENT_FIELDS[id as SegmentField].label, unit: SEGMENT_FIELDS[id as SegmentField].unit ?? "" })),
      limits: CUSTOM_FIELD_LIMITS,
    });
  });

  app.post("/", async (c) => {
    const db = c.env.DB;
    const fields = await loadCustomFields(db);
    if (fields.size >= CUSTOM_FIELD_LIMITS.fields) return c.json({ error: "too_many_fields" }, 400);
    const body = await c.req.json().catch(() => null);
    const res = normalizeCustomField(body, null, numberFieldIds(fields));
    if (!res.ok) return c.json({ error: res.error }, 400);
    if ([...fields.values()].some((f) => f.key === res.field.key)) return c.json({ error: "key_taken" }, 409);
    if ([...fields.values()].some((f) => f.label.toLowerCase() === res.field.label.toLowerCase())) return c.json({ error: "label_taken" }, 409);
    const id = newId();
    const now = new Date().toISOString();
    const sort = Math.max(0, ...[...fields.values()].map((f) => f.sort)) + 1;
    await db
      .prepare(`INSERT INTO custom_fields (id, key, label, type, config, sort, created_at, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, res.field.key, res.field.label, res.field.type, customFieldConfig(res.field), sort, now, c.get("user").email, now)
      .run();
    return c.json({ id, key: res.field.key }, 201);
  });

  /** Reihenfolge: {ids: [...]} */
  app.put("/order", async (c) => {
    const db = c.env.DB;
    const body = await c.req.json<{ ids?: unknown }>().catch(() => null);
    const ids = Array.isArray(body?.ids) ? body.ids.filter((x): x is string => typeof x === "string").slice(0, CUSTOM_FIELD_LIMITS.fields) : [];
    if (ids.length) await db.batch(ids.map((id, i) => db.prepare(`UPDATE custom_fields SET sort = ? WHERE id = ?`).bind(i + 1, id)));
    return c.json({ ok: true });
  });

  app.put("/:id", async (c) => {
    const db = c.env.DB;
    const fields = await loadCustomFields(db);
    const existing = fields.get(c.req.param("id"));
    if (!existing) return c.json({ error: "not_found" }, 404);
    const body = await c.req.json().catch(() => null);
    // Berechnetes Feld darf sich nicht selbst als Quelle nehmen.
    const res = normalizeCustomField(body, existing, numberFieldIds(fields).filter((id) => id !== existing.id));
    if (!res.ok) return c.json({ error: res.error }, 400);
    if ([...fields.values()].some((f) => f.id !== existing.id && f.label.toLowerCase() === res.field.label.toLowerCase())) return c.json({ error: "label_taken" }, 409);
    await db
      .prepare(`UPDATE custom_fields SET label = ?, config = ?, updated_at = ? WHERE id = ?`)
      .bind(res.field.label, customFieldConfig(res.field), new Date().toISOString(), existing.id)
      .run();
    return c.json({ ok: true });
  });

  app.delete("/:id", async (c) => {
    const db = c.env.DB;
    const id = c.req.param("id");
    const used = await usage(db, id);
    if (used.length) return c.json({ error: "field_in_use", usedBy: used }, 409);
    const r = await db.prepare(`DELETE FROM custom_fields WHERE id = ?`).bind(id).run();
    if (!r.meta.changes) return c.json({ error: "not_found" }, 404);
    await insertEventStmt(db, { type: "custom_field.deleted", data: { fieldId: id, by: c.get("user").email } }).run();
    return c.json({ ok: true });
  });

  /** Werte eines Kontakts. */
  app.get("/contacts/:id", async (c) => {
    const db = c.env.DB;
    const id = c.req.param("id");
    const exists = await db.prepare(`SELECT 1 FROM contacts WHERE id = ?`).bind(id).first();
    if (!exists) return c.json({ error: "not_found" }, 404);
    const fields = await loadCustomFields(db);
    return c.json({ fields: [...fields.values()], values: await contactFieldValues(db, id) });
  });

  /** Werte eines Kontakts setzen: {values: {feldId: wert|null}} (null/"" = löschen). */
  app.put("/contacts/:id", async (c) => {
    const db = c.env.DB;
    const id = c.req.param("id");
    const exists = await db.prepare(`SELECT 1 FROM contacts WHERE id = ?`).bind(id).first();
    if (!exists) return c.json({ error: "not_found" }, 404);
    const body = await c.req.json<{ values?: unknown }>().catch(() => null);
    const raw = body?.values && typeof body.values === "object" && !Array.isArray(body.values) ? (body.values as Record<string, unknown>) : null;
    if (!raw) return c.json({ error: "invalid_json" }, 400);
    const { writes, errors } = prepareFieldWrites(await loadCustomFields(db), raw);
    if (errors.length) return c.json({ error: "values_invalid", errors }, 400);
    await setContactFields(db, id, writes, c.get("user").email, "admin", new Date().toISOString());
    return c.json({ ok: true, values: await contactFieldValues(db, id) });
  });

  /**
   * CSV-Import (Datei wird im Browser gelesen), Blöcke à höchstens 200 Zeilen:
   * {rows: [{photovateId?, email?, values: {feldId: wert}}], dryRun?}. Zuordnung über Photovate-ID, sonst E-Mail.
   * Leere Zellen ändern nichts. Mit dryRun wird nur geprüft.
   */
  app.post("/import", async (c) => {
    const db = c.env.DB;
    const body = await c.req.json<{ rows?: unknown; dryRun?: unknown }>().catch(() => null);
    const rows = Array.isArray(body?.rows) ? body.rows.slice(0, IMPORT_ROWS) : null;
    if (!rows) return c.json({ error: "invalid_json" }, 400);
    const dryRun = body?.dryRun === true;
    const fields = await loadCustomFields(db);
    const by = c.get("user").email;
    const now = new Date().toISOString();

    type Row = { photovateId?: unknown; email?: unknown; values?: unknown };
    const parsed = rows.map((r: Row) => ({
      photovateId: typeof r?.photovateId === "string" ? r.photovateId.trim().slice(0, 64) : "",
      email: typeof r?.email === "string" ? r.email.trim().toLowerCase().slice(0, 254) : "",
      values: r?.values && typeof r.values === "object" ? (r.values as Record<string, unknown>) : {},
    }));
    const pvIds = [...new Set(parsed.map((r) => r.photovateId).filter(Boolean))];
    const emails = [...new Set(parsed.map((r) => r.email).filter(Boolean))];
    const byPv = new Map<string, string>();
    const byEmail = new Map<string, string[]>();
    for (let i = 0; i < pvIds.length; i += 90) {
      const part = pvIds.slice(i, i + 90);
      const res = await db.prepare(`SELECT id, photovate_id FROM contacts WHERE photovate_id IN (${part.map(() => "?").join(",")})`).bind(...part).all<{ id: string; photovate_id: string }>();
      for (const r of res.results) byPv.set(r.photovate_id, r.id);
    }
    for (let i = 0; i < emails.length; i += 90) {
      const part = emails.slice(i, i + 90);
      const res = await db.prepare(`SELECT id, email FROM contacts WHERE email IN (${part.map(() => "?").join(",")})`).bind(...part).all<{ id: string; email: string }>();
      for (const r of res.results) byEmail.set(r.email, [...(byEmail.get(r.email) ?? []), r.id]);
    }

    let matched = 0;
    let changed = 0;
    const errors: { row: number; error: string; fieldId?: string }[] = [];
    const stmts: D1PreparedStatement[] = [];
    parsed.forEach((r, i) => {
      let contactId = r.photovateId ? byPv.get(r.photovateId) : undefined;
      if (!contactId && r.email) {
        const hits = byEmail.get(r.email) ?? [];
        if (hits.length > 1) return void errors.push({ row: i, error: "email_ambiguous" });
        contactId = hits[0];
      }
      if (!contactId) return void errors.push({ row: i, error: r.photovateId || r.email ? "contact_not_found" : "no_key" });
      matched++;
      const nonEmpty = Object.fromEntries(Object.entries(r.values).filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== ""));
      const { writes, errors: e } = prepareFieldWrites(fields, nonEmpty);
      for (const x of e) errors.push({ row: i, error: x.error, fieldId: x.fieldId });
      const ok: FieldWrite[] = writes;
      if (!ok.length) return;
      changed++;
      if (!dryRun) stmts.push(...fieldWriteStmts(db, contactId, ok, by, now));
    });
    if (!dryRun && stmts.length) {
      for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
      await insertEventStmt(db, { type: "contacts.fields_imported", data: { contacts: changed, by } }).run();
    }
    return c.json({ rows: parsed.length, matched, changed, errors: errors.slice(0, 200), dryRun });
  });

  return app;
}
