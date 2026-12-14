import { Hono } from "hono";
import { germanPostalCode } from "../enrichment/engine.js";
import { checkAddresses, linkOperatorPlants, linkPlant, loadMastrMeta, MASTR_ATTRIBUTION, MASTR_NR, nextAddressBatch, OPERATOR_NR, updatePlantSummary } from "../mastr/plants.js";
import { importOperators, linkOperator, linkSuggestedStep, OPERATOR_STATUSES, setOperatorIgnored, unlinkOperator } from "../mastr/operators.js";
import type { AppDeps, AppEnv } from "../types.js";
import { parseRegistration, type MastrOperatorRow } from "@pv/shared";
import { loadPullState, photovateConfigured, pullRegistrationStep, savePullState } from "../mastr/photovate-docs.js";
import {
  linkRegistration,
  listRegistrations,
  loadRegistrationRow,
  MAX_PDF_BYTES,
  pdfTextItems,
  processRegistration,
  registrationFromRow,
  type RegistrationStatus,
} from "../mastr/registration.js";

const STATS_COLS = `plz, pv_units, pv_kwp, pv_with_storage, pv_eeg_ended, pv_eeg_ending, pv_new_12m, sp_units, sp_kwh`;

/** PV-Anlagen und Speicher aus dem Marktstammdatenregister: Kontakt-Anlagen, Adressabgleich, Marktzahlen je PLZ. */
export function mastrRoutes(deps: AppDeps = {}) {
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
    const [plants, market, operators] = await Promise.all([
      db
        .prepare(`SELECT mastr_nr, kind, plz, status, source, data, data_as_of, updated_at, updated_by FROM contact_plants WHERE contact_id = ? AND status <> 'rejected' ORDER BY kind DESC, mastr_nr`)
        .bind(id)
        .all<{ data: string }>(),
      plz ? db.prepare(`SELECT ${STATS_COLS} FROM mastr_postal_stats WHERE plz = ?`).bind(plz).first() : Promise.resolve(null),
      db.prepare(`SELECT abr, name FROM mastr_operators WHERE contact_id = ? AND match_status = 'linked' ORDER BY abr`).bind(id).all<{ abr: string; name: string }>(),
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
      operators: operators.results,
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

  // ---- Anlagenbetreiber aus dem eigenen MaStR-Zugang -------------------------------------------------------------

  /** Übersicht: alle importierten Betreiber mit Zuordnung bzw. Kandidaten (eigene Liste, wenige hundert Zeilen). */
  app.get("/operators", async (c) => {
    const db = c.env.DB;
    const rows = await db
      .prepare(
        `SELECT o.abr, o.name, o.plz, o.city, o.register_status, o.contact_id, o.match_status, o.match_quality, o.candidates, o.plants_linked,
                o.imported_at, o.updated_at, o.updated_by
         FROM mastr_operators o ORDER BY o.name COLLATE NOCASE, o.abr LIMIT 5000`,
      )
      .all<{ abr: string; contact_id: string | null; candidates: string; match_status: string }>();
    const ids = new Set<string>();
    const items = rows.results.map((r) => {
      let cand: string[] = [];
      try {
        const v = JSON.parse(r.candidates) as unknown;
        if (Array.isArray(v)) cand = v.filter((x): x is string => typeof x === "string");
      } catch {
        cand = [];
      }
      if (r.contact_id) ids.add(r.contact_id);
      for (const id of cand) ids.add(id);
      return { ...r, candidates: cand };
    });
    const contacts: Record<string, unknown> = {};
    const list = [...ids];
    for (let i = 0; i < list.length; i += 90) {
      const chunk = list.slice(i, i + 90);
      const res = await db
        .prepare(
          `SELECT id, first_name, last_name, company, street, postal_code, city, status, plant_kwp, plant_storage_kwh FROM contacts WHERE id IN (${chunk.map(() => "?").join(",")})`,
        )
        .bind(...chunk)
        .all<{ id: string }>();
      for (const r of res.results) contacts[r.id] = r;
    }
    const counts = Object.fromEntries(OPERATOR_STATUSES.map((s) => [s, 0])) as Record<string, number>;
    for (const r of items) counts[r.match_status] = (counts[r.match_status] ?? 0) + 1;
    return c.json({ items, contacts, counts });
  });

  /** Block der im Browser gelesenen CSV ({rows: [{nr, name, plz, city, status}]}, max. 200). */
  app.post("/operators/import", async (c) => {
    const body = await c.req.json<{ rows?: unknown }>().catch(() => ({}) as { rows?: unknown });
    if (!Array.isArray(body.rows) || body.rows.length > 200) return c.json({ error: "invalid_rows" }, 400);
    const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
    const rows: MastrOperatorRow[] = [];
    for (const r of body.rows as Record<string, unknown>[]) {
      const nr = str(r?.nr, 20)?.toUpperCase() ?? "";
      const name = str(r?.name, 200);
      const plz = str(r?.plz, 5);
      if (!OPERATOR_NR.test(nr) || !name) continue;
      rows.push({ nr, name, plz: plz && /^\d{5}$/.test(plz) ? plz : null, city: str(r?.city, 100), status: str(r?.status, 40) });
    }
    const counts = await importOperators(c.env.DB, rows, c.get("user").email);
    return c.json({ ok: true, accepted: rows.length, counts });
  });

  /** Betreiber einem Kontakt zuordnen ({contactId}) → alle Anlagen des Betreibers werden verknüpft. */
  app.post("/operators/:abr/link", async (c) => {
    const body = await c.req.json<{ contactId?: unknown }>().catch(() => ({}) as { contactId?: unknown });
    if (typeof body.contactId !== "string" || !body.contactId) return c.json({ error: "contact_required" }, 400);
    const r = await linkOperator(c.env.DB, c.env.ASSETS, c.req.param("abr"), body.contactId, c.get("user").email);
    if (r.result !== "ok") return c.json({ error: r.result }, 404);
    return c.json({ ok: true, units: r.units, plants: r.plants });
  });

  app.delete("/operators/:abr/link", async (c) => {
    const ok = await unlinkOperator(c.env.DB, c.req.param("abr"), c.get("user").email);
    return ok ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
  });

  /** Ignorieren ({ignored: true}) bzw. wieder abgleichen ({ignored: false}). */
  app.put("/operators/:abr/ignored", async (c) => {
    const body = await c.req.json<{ ignored?: unknown }>().catch(() => ({}) as { ignored?: unknown });
    if (typeof body.ignored !== "boolean") return c.json({ error: "invalid" }, 400);
    const ok = await setOperatorIgnored(c.env.DB, c.req.param("abr"), body.ignored, c.get("user").email);
    return ok ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
  });

  /** „Alle eindeutigen übernehmen“ – der Browser ruft wiederholt auf, bis done. */
  app.post("/operators/link-suggested", async (c) => {
    return c.json(await linkSuggestedStep(c.env.DB, c.env.ASSETS, c.get("user").email));
  });

  // ---- Registrierungsbestätigungen (PDF) ---------------------------------------------------------------------------

  /**
   * PDF hochladen (Rohdaten, Content-Type application/pdf, Header x-pv-upload: 1). ?contact=<id> ordnet fest diesem
   * Kontakt zu (Upload im Kontaktfenster). Die PDF wird nur ausgelesen, nicht gespeichert.
   */
  app.post("/registrations", async (c) => {
    const db = c.env.DB;
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (!bytes.length) return c.json({ error: "empty" }, 400);
    if (bytes.length > MAX_PDF_BYTES) return c.json({ error: "too_large" }, 413);
    if (new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-") return c.json({ error: "not_pdf" }, 400);
    const contactId = c.req.query("contact") || undefined;
    if (contactId && !(await db.prepare(`SELECT 1 FROM contacts WHERE id = ?`).bind(contactId).first())) return c.json({ error: "contact_not_found" }, 404);
    let reg;
    try {
      reg = parseRegistration(await pdfTextItems(bytes));
    } catch (e) {
      console.error("PDF nicht lesbar:", e instanceof Error ? e.message : e);
      return c.json({ error: "pdf_unreadable" }, 400);
    }
    if (!reg) return c.json({ error: "not_registration" }, 400);
    const r = await processRegistration(db, c.env.ASSETS, reg, { by: c.get("user").email, source: contactId ? "contact" : "upload", contactId });
    return c.json(r);
  });

  app.get("/registrations", async (c) => {
    const q = c.req.query("status") ?? "all";
    const status = (["linked", "review", "none", "ignored"] as const).includes(q as RegistrationStatus) ? (q as RegistrationStatus) : "all";
    return c.json(await listRegistrations(c.env.DB, status));
  });

  /** Abruf aus den Photovate-Dokumenten: Stand und Schalter. */
  app.get("/registrations/photovate", async (c) => {
    const state = await loadPullState(c.env.DB);
    const base = (c.env.PUBLIC_BASE_URL ?? "").replace(/\/+$/, "");
    return c.json({ configured: photovateConfigured(c.env), webhookUrl: base ? `${base}/webhooks/mastr/registration` : null, ...state });
  });
  app.put("/registrations/photovate", async (c) => {
    const body = await c.req.json<{ enabled?: unknown }>().catch(() => ({}) as { enabled?: unknown });
    if (typeof body.enabled !== "boolean") return c.json({ error: "invalid" }, 400);
    if (body.enabled && !photovateConfigured(c.env)) return c.json({ error: "photovate_not_configured" }, 400);
    const now = new Date().toISOString();
    const state = await loadPullState(c.env.DB);
    await savePullState(c.env.DB, { ...state, enabled: body.enabled, pausedUntil: null, ...(body.enabled ? { backlog: true } : {}) }, now);
    return c.json({ ok: true });
  });
  /** Ein Schritt von Hand („Jetzt abrufen“) – der Browser ruft wiederholt auf, bis done. */
  app.post("/registrations/photovate/step", async (c) => {
    if (!photovateConfigured(c.env)) return c.json({ error: "photovate_not_configured" }, 400);
    return c.json(await pullRegistrationStep(c.env, { max: 3, fetch: deps.crmFetch as typeof fetch | undefined }));
  });

  /** Von Hand einem Kontakt zuordnen (Kandidat oder gesuchter Kontakt). */
  app.post("/registrations/:see/link", async (c) => {
    const db = c.env.DB;
    const body = await c.req.json<{ contactId?: unknown }>().catch(() => ({}) as { contactId?: unknown });
    if (typeof body.contactId !== "string") return c.json({ error: "invalid" }, 400);
    const row = await loadRegistrationRow(db, c.req.param("see"));
    if (!row) return c.json({ error: "not_found" }, 404);
    if (!(await db.prepare(`SELECT 1 FROM contacts WHERE id = ?`).bind(body.contactId).first())) return c.json({ error: "contact_not_found" }, 404);
    const plant = await linkRegistration(db, c.env.ASSETS, registrationFromRow(row), body.contactId, "confirmed", c.get("user").email);
    return c.json({ ok: true, plant });
  });

  /** Ignorieren ({ignored: true}) bzw. wieder zur Prüfung ({ignored: false}). */
  app.put("/registrations/:see/ignored", async (c) => {
    const body = await c.req.json<{ ignored?: unknown }>().catch(() => ({}) as { ignored?: unknown });
    if (typeof body.ignored !== "boolean") return c.json({ error: "invalid" }, 400);
    const r = await c.env.DB.prepare(
      `UPDATE mastr_registrations SET status = CASE WHEN ? THEN 'ignored' WHEN candidates <> '[]' THEN 'review' ELSE 'none' END, updated_at = ?, updated_by = ?
       WHERE see = ? AND status <> 'linked'`,
    )
      .bind(body.ignored ? 1 : 0, new Date().toISOString(), c.get("user").email, c.req.param("see"))
      .run();
    return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
  });

  /** Eintrag aus der Liste entfernen (verknüpfte Anlagen bleiben am Kontakt). */
  app.delete("/registrations/:see", async (c) => {
    await c.env.DB.prepare(`DELETE FROM mastr_registrations WHERE see = ?`).bind(c.req.param("see")).run();
    return c.json({ ok: true });
  });

  return app;
}
