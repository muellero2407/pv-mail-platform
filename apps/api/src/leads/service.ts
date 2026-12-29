import { tagLeadInterests } from "../enrichment/engine.js";
import type { ParsedLead } from "@pv/shared";
import { newId } from "../lib/ids.js";

export type IngestResult =
  | { status: "stored"; leadId: string; contactId: string | null; contactCreated: boolean }
  | { status: "duplicate"; leadId: string | null }
  | { status: "rejected"; reason: string };

type ContactFields = {
  email: string | null;
  phone: string | null;
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  street: string | null;
  postal_code: string | null;
  city: string | null;
  country: string | null;
};

const FIELDS = ["email", "phone", "first_name", "last_name", "company", "street", "postal_code", "city", "country"] as const;

function fieldsOf(lead: ParsedLead): ContactFields {
  const c = lead.contact;
  const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return {
    email: s(c.email),
    phone: s(c.phone),
    first_name: s(c.firstName),
    last_name: s(c.lastName),
    company: s(c.company),
    street: s(c.street),
    postal_code: s(c.postalCode),
    city: s(c.city),
    country: s(c.country),
  };
}

/**
 * Speichert einen eingehenden Lead (quellenneutral) und ordnet ihn einem Kontakt zu.
 * - Dedupe über (source, external_lead_id): Wiederholungen sind unschädlich.
 * - Test-Leads werden gespeichert, legen aber keinen Kontakt an.
 * - Ein Lead ist KEINE Newsletter-Einwilligung: neue Kontakte bekommen Status 'none', es entsteht kein Consent,
 *   der Status bestehender Kontakte bleibt unverändert.
 * - Bestehender Kontakt (E-Mail, sonst Telefon): nur verknüpfen. Fehlende Angaben werden nur bei Kontakten
 *   ohne Photovate-ID ergänzt (Photovate-Stammdaten bleiben führend).
 */
export async function ingestLead(
  db: D1Database,
  lead: ParsedLead,
  now: string,
  opts: { contactId?: string | null } = {},
): Promise<IngestResult> {
  if (!lead.externalLeadId) return { status: "rejected", reason: "lead_id fehlt" };

  const existing = await db
    .prepare(`SELECT id FROM leads WHERE source = ? AND external_lead_id = ?`)
    .bind(lead.source, lead.externalLeadId)
    .first<{ id: string }>();
  if (existing) return { status: "duplicate", leadId: existing.id };

  const f = fieldsOf(lead);
  const leadId = newId();
  let contactId: string | null = null;
  let contactCreated = false;
  const stmts: D1PreparedStatement[] = [];

  // Fester Kontakt (z. B. WhatsApp-Gespräch, schon zugeordnet): nur verknüpfen, nichts ändern.
  const fixed = opts.contactId && !lead.isTest ? await db.prepare(`SELECT id FROM contacts WHERE id = ?`).bind(opts.contactId).first<{ id: string }>() : null;
  if (fixed) {
    contactId = fixed.id;
  } else if (!lead.isTest && (f.email || f.phone)) {
    const found = f.email
      ? await db
          .prepare(`SELECT id, photovate_id FROM contacts WHERE email = ? ORDER BY (photovate_id IS NOT NULL) DESC, created_at, id LIMIT 1`)
          .bind(f.email)
          .first<{ id: string; photovate_id: string | null }>()
      : await db
          .prepare(`SELECT id, photovate_id FROM contacts WHERE phone = ? ORDER BY (photovate_id IS NOT NULL) DESC, created_at, id LIMIT 1`)
          .bind(f.phone)
          .first<{ id: string; photovate_id: string | null }>();
    if (found) {
      contactId = found.id;
      if (!found.photovate_id) {
        stmts.push(
          db
            .prepare(
              `UPDATE contacts SET ${FIELDS.map((k) => `${k} = coalesce(${k}, ?)`).join(", ")}, updated_at = ? WHERE id = ?`,
            )
            .bind(...FIELDS.map((k) => f[k]), now, found.id),
        );
      }
    } else {
      contactId = newId();
      contactCreated = true;
      stmts.push(
        db
          .prepare(
            `INSERT INTO contacts (id, ${FIELDS.join(", ")}, status, source, created_at, updated_at)
             VALUES (?, ${FIELDS.map(() => "?").join(", ")}, 'none', ?, ?, ?)`,
          )
          .bind(contactId, ...FIELDS.map((k) => f[k]), lead.source, now, now),
      );
    }
  }

  stmts.push(
    db
      .prepare(
        `INSERT INTO leads (id, source, external_lead_id, form_id, form_name, campaign_id, campaign_name, ad_group_id, ad_id,
                            click_id, click_id_type, utm, is_test, raw_payload, contact_id, status, received_at, processed_at, updated_at, contact_data)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'processed', ?, ?, ?, ?)
         ON CONFLICT (source, external_lead_id) DO NOTHING`,
      )
      .bind(
        leadId,
        lead.source,
        lead.externalLeadId,
        lead.formId ?? null,
        lead.formName ?? null,
        lead.campaignId ?? null,
        lead.campaignName ?? null,
        lead.adGroupId ?? null,
        lead.adId ?? null,
        lead.clickId ?? null,
        lead.clickIdType ?? null,
        JSON.stringify(lead.utm ?? {}),
        lead.isTest ? 1 : 0,
        JSON.stringify(lead.rawPayload ?? {}),
        contactId,
        now,
        now,
        now,
        JSON.stringify(f),
      ),
    // Ereignis für Automationen (Phase 5) – ohne Personendaten.
    db
      .prepare(`INSERT INTO events (id, type, channel, contact_id, data, occurred_at, created_at) VALUES (?, 'lead.received', NULL, ?, ?, ?, ?)`)
      .bind(newId(), contactId, JSON.stringify({ leadId, source: lead.source, isTest: lead.isTest, contactCreated, campaignId: lead.campaignId ?? null }), now, now),
  );
  await db.batch(stmts);
  // Interessen aus dem Formular sofort als Merkmal (damit Automationen sie schon im ersten Schritt sehen). Fehler nicht fatal.
  if (contactId && !lead.isTest) await tagLeadInterests(db, [leadId], now).catch((e: unknown) => console.warn("Interessen aus Anfrage:", e instanceof Error ? e.message : String(e)));
  return { status: "stored", leadId, contactId, contactCreated };
}
