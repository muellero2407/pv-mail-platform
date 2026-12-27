import { Hono } from "hono";
import {
  ENERGY_PROFILE,
  energyKeyFacts,
  evaluateEnergyConcept,
  isValidEmail,
  normalizeEmail,
  normalizeEnergyAnswers,
} from "@pv/shared";
import { removeContacts } from "../crm/writeback.js";
import { newId } from "../lib/ids.js";
import { normalizePhone } from "../leads/landingpage.js";
import type { AppEnv } from "../types.js";

/** Bearbeitbare Angaben einer Anfrage (Schlüssel wie in leads.contact_data). */
const EDIT_FIELDS = ["first_name", "last_name", "company", "email", "phone", "street", "postal_code", "city"] as const;
type EditField = (typeof EDIT_FIELDS)[number];
const MAX_LEN: Record<EditField, number> = { first_name: 100, last_name: 100, company: 200, email: 254, phone: 40, street: 200, postal_code: 20, city: 100 };

/**
 * Energiekonzept einer Anfrage für das Cockpit: Stichpunkte, Profil, Empfehlungen, Zusammenfassung.
 * Wird aus den gespeicherten Antworten neu berechnet (gleiche Regeln wie auf der Seite) – so haben auch
 * ältere Anfragen die Stichpunkte. Der Beratungstyp steht bewusst nur im Kontaktfenster.
 */
function energyDetail(v: unknown) {
  if (!v || typeof v !== "object") return null;
  const ec = v as Record<string, unknown>;
  const answers = normalizeEnergyAnswers(ec.answers);
  if (!Object.keys(answers).length) return null;
  const result = evaluateEnergyConcept(answers);
  const wantsConsultation = ec.wantsConsultation === true;
  return {
    wantsConsultation,
    facts: energyKeyFacts(answers, result, wantsConsultation).map(([label, value]) => ({ label, value })),
    profile: ENERGY_PROFILE.map((p) => ({ label: p.label, value: result.profile[p.id] })),
    recommendations: result.recommendations.map((r) => ({ tier: r.tier, title: r.title, reason: r.reason })),
    summary: typeof ec.summary === "string" ? ec.summary : result.summary,
  };
}

function parseJson(v: string | null): Record<string, unknown> {
  if (!v) return {};
  try {
    const o = JSON.parse(v) as unknown;
    return o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

const RAW_KEY: Record<EditField, string> = {
  first_name: "firstName",
  last_name: "lastName",
  company: "company",
  email: "email",
  phone: "phone",
  street: "street",
  postal_code: "postalCode",
  city: "city",
};

/** Angaben der Anfrage: contact_data (seit 0016), für ältere Anfragen aus dem Rohdatensatz. */
function leadFields(contactData: string | null, raw: Record<string, unknown>): Record<EditField, string | null> {
  const data = parseJson(contactData);
  const out = {} as Record<EditField, string | null>;
  for (const k of EDIT_FIELDS) out[k] = contactData ? str(data[k]) : str(raw[RAW_KEY[k]]);
  return out;
}

interface LeadDbRow {
  id: string;
  source: string;
  form_name: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  click_id_type: string | null;
  utm: string | null;
  is_test: number;
  status: string;
  raw_payload: string | null;
  contact_data: string | null;
  contact_id: string | null;
  crm_lead_id: string | null;
  received_at: string;
  updated_at: string | null;
}

const MAX_LIMIT = 100;

/** Admin: eingegangene Leads ansehen, bearbeiten und löschen. */
export function leadRoutes() {
  const app = new Hono<AppEnv>();

  app.get("/", async (c) => {
    const q = (c.req.query("q") ?? "").trim().toLowerCase();
    const source = (c.req.query("source") ?? "").trim();
    const tests = c.req.query("tests") === "1";
    const limit = Math.min(Math.max(Number.parseInt(c.req.query("limit") ?? "50", 10) || 50, 1), MAX_LIMIT);
    const offset = Math.max(Number.parseInt(c.req.query("offset") ?? "0", 10) || 0, 0);

    const where: string[] = [];
    const binds: unknown[] = [];
    if (!tests) where.push("l.is_test = 0");
    if (source) {
      where.push("l.source = ?");
      binds.push(source);
    }
    if (q) {
      where.push(
        `(instr(lower(coalesce(c.email,'')), ?) > 0 OR instr(lower(coalesce(c.first_name,'') || ' ' || coalesce(c.last_name,'')), ?) > 0
          OR instr(coalesce(l.campaign_id,''), ?) > 0)`,
      );
      binds.push(q, q, q);
    }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const from = `FROM leads l LEFT JOIN contacts c ON c.id = l.contact_id ${whereSql}`;

    const [rows, total, summary] = await Promise.all([
      c.env.DB.prepare(
        `SELECT l.id, l.source, l.form_id, l.campaign_id, l.click_id_type, l.click_id IS NOT NULL AS has_click_id, l.is_test, l.status,
                l.received_at, l.contact_id, c.first_name, c.last_name, c.email, c.phone, c.status AS contact_status,
                c.photovate_id IS NOT NULL AS in_photovate
         ${from}
         ORDER BY l.received_at DESC, l.id DESC
         LIMIT ? OFFSET ?`,
      )
        .bind(...binds, limit, offset)
        .all(),
      c.env.DB.prepare(`SELECT COUNT(*) AS n ${from}`).bind(...binds).first<{ n: number }>(),
      c.env.DB.prepare(
        `SELECT source, SUM(is_test = 0) AS leads, SUM(is_test = 1) AS tests, MAX(received_at) AS last_at,
                SUM(is_test = 0 AND received_at >= ?) AS last_7d
         FROM leads GROUP BY source ORDER BY source`,
      )
        .bind(new Date(Date.now() - 7 * 86400_000).toISOString())
        .all(),
    ]);
    const base = (c.env.PUBLIC_BASE_URL ?? "").replace(/\/+$/, "");
    return c.json({
      items: rows.results,
      total: total?.n ?? 0,
      summary: summary.results,
      webhooks: { google_ads: `${base}/webhooks/google-ads/leads`, meta_ads: `${base}/webhooks/meta/leads`, landingpage: `${base}/webhooks/leads`, form: `${base}/f/anfrage`, energy: `${base}/f/energiekonzept`, adScript: `${base}/f/a.js` },
    });
  });

  /** Eine Anfrage vollständig: Angaben, Nachricht, Herkunft, Kontakt, Photovate-Übertragung. */
  app.get("/:id", async (c) => {
    const db = c.env.DB;
    const l = await db
      .prepare(
        `SELECT id, source, form_name, campaign_id, campaign_name, click_id_type, utm, is_test, status, raw_payload, contact_data, contact_id,
                crm_lead_id, received_at, updated_at FROM leads WHERE id = ?`,
      )
      .bind(c.req.param("id"))
      .first<LeadDbRow>();
    if (!l) return c.json({ error: "not_found" }, 404);
    const [contact, otherLeads, writes] = await Promise.all([
      l.contact_id
        ? db
            .prepare(`SELECT id, first_name, last_name, company, email, phone, status, photovate_id FROM contacts WHERE id = ?`)
            .bind(l.contact_id)
            .first()
        : Promise.resolve(null),
      l.contact_id
        ? db.prepare(`SELECT COUNT(*) AS n FROM leads WHERE contact_id = ? AND id <> ?`).bind(l.contact_id, l.id).first<{ n: number }>()
        : Promise.resolve(null),
      db
        .prepare(`SELECT id, status, last_error, result, created_at, updated_at FROM crm_writes WHERE lead_id = ? ORDER BY created_at DESC LIMIT 5`)
        .bind(l.id)
        .all(),
    ]);
    const raw = parseJson(l.raw_payload);
    const fields = leadFields(l.contact_data, raw);
    const answers =
      raw.answers && typeof raw.answers === "object" && !Array.isArray(raw.answers)
        ? Object.entries(raw.answers as Record<string, unknown>)
            .map(([q, v]) => ({ question: q, answer: Array.isArray(v) ? v.join(", ") : String(v ?? "") }))
            .filter((a) => a.answer)
        : [];
    return c.json({
      lead: {
        id: l.id,
        source: l.source,
        form_name: l.form_name,
        campaign_id: l.campaign_id,
        campaign_name: l.campaign_name,
        click_id_type: l.click_id_type,
        utm: parseJson(l.utm),
        is_test: l.is_test,
        received_at: l.received_at,
        updated_at: l.updated_at,
        crm_lead_id: l.crm_lead_id,
        fields,
        message: str(raw.message),
        interests: Array.isArray(raw.interests) ? raw.interests.filter((x): x is string => typeof x === "string") : [],
        answers,
        page_url: str(raw.pageUrl),
        newsletter_requested: raw.newsletterRequested === true,
        edited: raw.edited ?? null,
        energy: energyDetail(raw.energyConcept),
      },
      contact,
      otherLeads: otherLeads?.n ?? 0,
      writes: writes.results,
    });
  });

  /**
   * Anfrage bearbeiten (Tippfehler, fehlende Angaben). Geändert werden die Angaben der Anfrage – sie werden bei der
   * Übertragung nach Photovate verwendet. Ein Kontakt, den es nur bei uns gibt, wird mit angepasst; Photovate-Kontakte
   * bleiben unverändert (Photovate ist führend). Die E-Mail eines Kontakts mit Einwilligung bleibt gesperrt,
   * weil die Einwilligung an der Adresse hängt.
   */
  app.put("/:id", async (c) => {
    const db = c.env.DB;
    const by = c.get("user").email;
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const l = await db
      .prepare(`SELECT id, raw_payload, contact_data, contact_id, is_test FROM leads WHERE id = ?`)
      .bind(c.req.param("id"))
      .first<{ id: string; raw_payload: string | null; contact_data: string | null; contact_id: string | null; is_test: number }>();
    if (!l) return c.json({ error: "not_found" }, 404);

    const raw = parseJson(l.raw_payload);
    const data = parseJson(l.contact_data);
    const before = leadFields(l.contact_data, raw);
    const next = {} as Record<EditField, string | null>;
    for (const k of EDIT_FIELDS) {
      const v = body[k];
      if (v === undefined) next[k] = before[k];
      else if (v === null || typeof v === "string") next[k] = v === null ? null : str(v.replace(/\s+/g, " "))?.slice(0, MAX_LEN[k]) ?? null;
      else return c.json({ error: "invalid_field", field: k }, 400);
    }
    if (next.email) {
      if (!isValidEmail(next.email)) return c.json({ error: "invalid_email" }, 400);
      next.email = normalizeEmail(next.email);
    }
    if (next.phone) {
      const p = normalizePhone(next.phone);
      if (!p) return c.json({ error: "invalid_phone" }, 400);
      next.phone = p;
    }
    if (!next.email && !next.phone) return c.json({ error: "email_or_phone_required" }, 400);

    let messageChanged = false;
    if (body.message !== undefined) {
      if (body.message !== null && typeof body.message !== "string") return c.json({ error: "invalid_field", field: "message" }, 400);
      const m = body.message === null ? null : (str(body.message)?.slice(0, 5000) ?? null);
      if (m !== str(raw.message)) {
        if (raw.originalMessage === undefined) raw.originalMessage = raw.message ?? null;
        raw.message = m;
        messageChanged = true;
      }
    }
    const changed = EDIT_FIELDS.filter((k) => next[k] !== before[k]);
    if (!changed.length && !messageChanged) return c.json({ ok: true, changed: [], contactUpdated: false });

    const now = new Date().toISOString();
    raw.edited = { at: now, by };
    const stmts: D1PreparedStatement[] = [
      db.prepare(`UPDATE leads SET contact_data = ?, raw_payload = ?, updated_at = ? WHERE id = ?`).bind(JSON.stringify({ ...data, ...next }), JSON.stringify(raw), now, l.id),
    ];

    // Kontakt nur bei uns → mit anpassen (nur geänderte Felder).
    let contactUpdated = false;
    let contactNote: string | null = null;
    if (l.contact_id && changed.length) {
      const ct = await db
        .prepare(`SELECT id, status, email, photovate_id FROM contacts WHERE id = ?`)
        .bind(l.contact_id)
        .first<{ id: string; status: string; email: string | null; photovate_id: string | null }>();
      if (ct?.photovate_id) contactNote = "photovate";
      else if (ct) {
        const cols = changed.filter((k) => k !== "email" || next.email !== ct.email);
        if (cols.includes("email")) {
          if (ct.status !== "none") return c.json({ error: "email_locked" }, 409);
          if (!next.email) return c.json({ error: "email_required" }, 400);
          const dup = await db.prepare(`SELECT id FROM contacts WHERE email = ? AND id <> ? LIMIT 1`).bind(next.email, ct.id).first();
          if (dup) return c.json({ error: "email_taken" }, 409);
        }
        if (cols.length) {
          stmts.push(
            db
              .prepare(`UPDATE contacts SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
              .bind(...cols.map((k) => next[k]), now, ct.id),
          );
          contactUpdated = true;
        }
      }
    }
    stmts.push(
      db
        .prepare(`INSERT INTO events (id, type, channel, contact_id, data, occurred_at, created_at) VALUES (?, 'lead.edited', NULL, ?, ?, ?, ?)`)
        .bind(newId(), l.contact_id, JSON.stringify({ leadId: l.id, fields: changed, message: messageChanged, contactUpdated, by }), now, now),
    );
    await db.batch(stmts);
    return c.json({ ok: true, changed, messageChanged, contactUpdated, contactNote });
  });

  /**
   * Anfrage löschen. Mit `?contact=1` zusätzlich den Kontakt – nur wenn es ihn nur bei uns gibt und er keine
   * weiteren Anfragen hat (Photovate-Kontakte bleiben immer). Ein schon nach Photovate übertragener Lead bleibt
   * in Photovate bestehen.
   */
  app.delete("/:id", async (c) => {
    const db = c.env.DB;
    const by = c.get("user").email;
    const withContact = c.req.query("contact") === "1";
    const l = await db
      .prepare(`SELECT id, source, contact_id, crm_lead_id, is_test FROM leads WHERE id = ?`)
      .bind(c.req.param("id"))
      .first<{ id: string; source: string; contact_id: string | null; crm_lead_id: string | null; is_test: number }>();
    if (!l) return c.json({ error: "not_found" }, 404);

    let deleteContact = false;
    if (withContact && l.contact_id) {
      const ct = await db
        .prepare(`SELECT photovate_id, (SELECT COUNT(*) FROM leads WHERE contact_id = contacts.id AND id <> ?) AS others FROM contacts WHERE id = ?`)
        .bind(l.id, l.contact_id)
        .first<{ photovate_id: string | null; others: number }>();
      if (ct?.photovate_id) return c.json({ error: "contact_in_crm" }, 409);
      if (ct && ct.others > 0) return c.json({ error: "contact_has_other_leads" }, 409);
      deleteContact = !!ct;
    }

    const now = new Date().toISOString();
    const stmts: D1PreparedStatement[] = [
      db.prepare(`UPDATE crm_writes SET status = 'cancelled', last_error = 'Anfrage gelöscht', updated_at = ? WHERE lead_id = ? AND status = 'pending'`).bind(now, l.id),
      db.prepare(`UPDATE ad_conversions SET status = 'skipped', last_error = 'Anfrage gelöscht' WHERE lead_id = ? AND status = 'pending'`).bind(l.id),
      db.prepare(`DELETE FROM score_points WHERE dedupe_key = ?`).bind(`lead:${l.id}`),
      db.prepare(`DELETE FROM leads WHERE id = ?`).bind(l.id),
      db
        .prepare(`INSERT INTO events (id, type, channel, contact_id, data, occurred_at, created_at) VALUES (?, 'lead.deleted', NULL, ?, ?, ?, ?)`)
        .bind(newId(), deleteContact ? null : l.contact_id, JSON.stringify({ leadId: l.id, source: l.source, crmLeadId: l.crm_lead_id, withContact: deleteContact, by }), now, now),
    ];
    // Kontakt bleibt: Punkte und Profil (Anfragen-Zahl, Lebenszyklus) neu berechnen lassen.
    if (l.contact_id && !deleteContact)
      stmts.push(db.prepare(`UPDATE contacts SET score_updated_at = CASE WHEN score_updated_at IS NULL THEN NULL ELSE '' END, updated_at = ? WHERE id = ?`).bind(now, l.contact_id));
    await db.batch(stmts);
    if (deleteContact && l.contact_id) await removeContacts(db, [l.contact_id], by, now);
    return c.json({ ok: true, contactDeleted: deleteContact, inPhotovate: !!l.crm_lead_id });
  });

  return app;
}
