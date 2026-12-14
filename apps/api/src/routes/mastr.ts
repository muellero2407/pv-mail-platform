import { Hono } from "hono";
import { germanPostalCode } from "../enrichment/engine.js";
import { checkAddresses, linkOperatorPlants, linkPlant, loadMastrMeta, MASTR_ATTRIBUTION, MASTR_NR, nextAddressBatch, OPERATOR_NR, updatePlantSummary } from "../mastr/plants.js";
import type { AppEnv } from "../types.js";

const STATS_COLS = `plz, pv_units, pv_kwp, pv_with_storage, pv_eeg_ended, pv_eeg_ending, pv_new_12m, sp_units, sp_kwh`;

/** PV-Anlagen und Speicher aus dem Marktstammdatenregister: Kontakt-Anlagen, Adressabgleich, Marktzahlen je PLZ. */
export function mastrRoutes() {
  const app = new Hono<AppEnv>();

  /** Einstellungen → PV-Anlagen (Register): Stand, Zähler, PLZ der Kontakte mit Marktzahlen. */
  app.get("/", async (c) => {
    const db = c.env.DB;
    const meta = await loadMastrMeta(db);
    const [counts, markets] = await Promise.all([
      db
        .prepare(
          `SELECT (SELECT COUNT(DISTINCT contact_id) FROM contact_plants WHERE status = 'linked') AS linked,
                  (SELECT COUNT(DISTINCT contact_id) FROM contact_plants WHERE status = 'suggested') AS suggested,
                  (SELECT COUNT(*) FROM contacts WHERE id IN (SELECT contact_id FROM contact_plants WHERE status = 'linked')
                     AND (plant_storage_kwh IS NOT NULL OR plant_has_storage = 1)) AS with_storage,
                  (SELECT COUNT(*) FROM contacts WHERE street IS NOT NULL AND street <> '' AND postal_code GLOB '[0-9][0-9][0-9][0-9][0-9]'
                     AND (plant_checked_at IS NULL OR plant_checked_at < ?)) AS to_check`,
        )
        .bind(meta?.asOf ?? "9999")
        .first<Record<string, number | null>>(),
      db
        .prepare(
          // Erst je PLZ zählen (ein Durchlauf über contacts), dann nur die 30 größten mit Marktzahlen verbinden.
          `SELECT s.${STATS_COLS.split(", ").join(", s.")}, p.place, c.contacts, c.subscribed
           FROM (SELECT postal_code, COUNT(*) AS contacts, SUM(CASE WHEN status = 'subscribed' THEN 1 ELSE 0 END) AS subscribed
                 FROM contacts WHERE postal_code GLOB '[0-9][0-9][0-9][0-9][0-9]' GROUP BY postal_code) c
           JOIN mastr_postal_stats s ON s.plz = c.postal_code LEFT JOIN postal_codes p ON p.plz = s.plz
           ORDER BY c.contacts DESC LIMIT 30`,
        )
        .all(),
    ]);
    return c.json({
      data: meta,
      counts: Object.fromEntries(Object.entries(counts ?? {}).map(([k, v]) => [k, v ?? 0])),
      markets: markets.results,
      attribution: MASTR_ATTRIBUTION,
    });
  });

  /** Adressabgleich in Etappen (eine PLZ je Aufruf, wegen CPU-Grenze). Die Seite ruft so lange, bis done. */
  app.post("/match-step", async (c) => {
    const db = c.env.DB;
    const meta = await loadMastrMeta(db);
    if (!meta) return c.json({ error: "no_data" }, 409);
    const batch = await nextAddressBatch(db, meta.asOf);
    if (!batch) return c.json({ done: true, found: 0 });
    const found = await checkAddresses(db, c.env.ASSETS, batch.plz, batch.contacts);
    return c.json({ done: false, plz: batch.plz, checked: batch.contacts.length, found: found ?? 0, inArea: found !== null });
  });

  /** Offene Vorschläge aus dem Adressabgleich (zum Abarbeiten auf der Einstellungsseite). */
  app.get("/suggestions", async (c) => {
    const rows = await c.env.DB.prepare(
      `SELECT p.contact_id, p.mastr_nr, p.kind, p.data, c.first_name, c.last_name, c.company, c.street, c.postal_code, c.city, c.status
       FROM contact_plants p JOIN contacts c ON c.id = p.contact_id
       WHERE p.status = 'suggested'
       ORDER BY c.postal_code, c.last_name, c.company, p.contact_id, p.kind DESC
       LIMIT 500`,
    ).all<Record<string, unknown> & { data: string }>();
    return c.json({
      items: rows.results.map((r) => {
        let d: unknown = {};
        try {
          d = JSON.parse(r.data);
        } catch {
          d = {};
        }
        return { ...r, data: d };
      }),
    });
  });

  /** Anlagen eines Kontakts + Marktzahlen seiner PLZ. Beim ersten Öffnen wird die Anschrift abgeglichen. */
  app.get("/contacts/:id", async (c) => {
    const db = c.env.DB;
    const id = c.req.param("id");
    const contact = await db
      .prepare(`SELECT id, street, postal_code, country, plant_checked_at FROM contacts WHERE id = ?`)
      .bind(id)
      .first<{ id: string; street: string | null; postal_code: string | null; country: string | null; plant_checked_at: string | null }>();
    if (!contact) return c.json({ error: "not_found" }, 404);
    const meta = await loadMastrMeta(db);
    const plz = germanPostalCode(contact.postal_code, contact.country);
    if (meta && plz && contact.street && (!contact.plant_checked_at || contact.plant_checked_at < meta.asOf)) {
      await checkAddresses(db, c.env.ASSETS, plz, [{ ...contact, postal_code: plz }]);
    }
    const [plants, market] = await Promise.all([
      db
        .prepare(`SELECT mastr_nr, kind, plz, status, source, data, data_as_of, updated_at, updated_by FROM contact_plants WHERE contact_id = ? AND status <> 'rejected' ORDER BY kind DESC, mastr_nr`)
        .bind(id)
        .all<{ data: string }>(),
      plz ? db.prepare(`SELECT ${STATS_COLS} FROM mastr_postal_stats WHERE plz = ?`).bind(plz).first() : Promise.resolve(null),
    ]);
    return c.json({
      data: meta,
      plants: plants.results.map((p) => {
        let d: unknown = {};
        try {
          d = JSON.parse(p.data);
        } catch {
          d = {};
        }
        return { ...p, data: d };
      }),
      market,
      plz,
      attribution: MASTR_ATTRIBUTION,
    });
  });

  /**
   * Anlage per MaStR-Nummer (SEE…) zuordnen; PLZ der Anlage, wenn sie nicht die des Kontakts ist.
   * Mit Betreibernummer (ABR…) werden alle Anlagen dieses Betreibers im Datenbestand verknüpft (PLZ egal).
   */
  app.post("/contacts/:id/plants", async (c) => {
    const db = c.env.DB;
    const id = c.req.param("id");
    const body = await c.req.json<{ nr?: unknown; plz?: unknown }>().catch(() => ({}) as { nr?: unknown; plz?: unknown });
    const nr = typeof body.nr === "string" ? body.nr.trim().toUpperCase().replace(/\s+/g, "") : "";
    if (OPERATOR_NR.test(nr)) {
      const exists = await db.prepare(`SELECT 1 FROM contacts WHERE id = ?`).bind(id).first();
      if (!exists) return c.json({ error: "not_found" }, 404);
      const r = await linkOperatorPlants(db, c.env.ASSETS, id, nr, c.get("user").email);
      if (r.result === "not_in_data") return c.json({ error: "operator_data_missing" }, 404);
      if (r.result === "not_found") return c.json({ error: "operator_not_found" }, 404);
      if (r.result === "too_many") return c.json({ error: "operator_too_many" }, 400);
      return c.json({ ok: true, units: r.units });
    }
    if (!MASTR_NR.test(nr)) return c.json({ error: "invalid_number" }, 400);
    const contact = await db.prepare(`SELECT postal_code, country FROM contacts WHERE id = ?`).bind(id).first<{ postal_code: string | null; country: string | null }>();
    if (!contact) return c.json({ error: "not_found" }, 404);
    const plz = typeof body.plz === "string" && /^\d{5}$/.test(body.plz.trim()) ? body.plz.trim() : germanPostalCode(contact.postal_code, contact.country);
    if (!plz) return c.json({ error: "plz_required" }, 400);
    const r = await linkPlant(db, c.env.ASSETS, id, nr, plz, c.get("user").email);
    if (r === "not_in_data") return c.json({ error: "plz_not_in_data" }, 404);
    if (r === "not_found") return c.json({ error: "unit_not_found" }, 404);
    return c.json({ ok: true });
  });

  /** Vorschlag bestätigen (linked) oder als „nicht zugehörig“ markieren (rejected, wird nicht erneut vorgeschlagen). */
  app.put("/contacts/:id/plants/:nr", async (c) => {
    const db = c.env.DB;
    const id = c.req.param("id");
    const body = await c.req.json<{ status?: unknown }>().catch(() => ({}) as { status?: unknown });
    if (body.status !== "linked" && body.status !== "rejected") return c.json({ error: "invalid_status" }, 400);
    const r = await db
      .prepare(`UPDATE contact_plants SET status = ?, updated_at = ?, updated_by = ? WHERE contact_id = ? AND mastr_nr = ?`)
      .bind(body.status, new Date().toISOString(), c.get("user").email, id, c.req.param("nr"))
      .run();
    if (!r.meta.changes) return c.json({ error: "not_found" }, 404);
    await updatePlantSummary(db, id);
    return c.json({ ok: true });
  });

  app.delete("/contacts/:id/plants/:nr", async (c) => {
    const db = c.env.DB;
    const id = c.req.param("id");
    await db.prepare(`DELETE FROM contact_plants WHERE contact_id = ? AND mastr_nr = ?`).bind(id, c.req.param("nr")).run();
    await updatePlantSummary(db, id);
    return c.json({ ok: true });
  });

  return app;
}
