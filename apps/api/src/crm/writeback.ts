import { purgeContactMediaStmt } from "../whatsapp/media.js";
import { newId } from "../lib/ids.js";

/**
 * Rückübertragung nach Photovate (Schritt 2f) – PROBELAUF, nur lesend.
 *
 * Zeigt, was später geschrieben würde. Der eigentliche Schreibschritt folgt erst, wenn
 * Photovate das Format zum Anlegen/Ändern von Kontakten bestätigt hat (keine Endpunkte raten).
 *
 * Kategorien:
 *   set_flag    – in Photovate vorhanden, bei uns angemeldet, Haken „newsletter“ fehlt → Haken setzen
 *   clear_flag  – Haken gesetzt, aber bei uns abgemeldet/unzustellbar/Beschwerde oder gesperrt → Haken entfernen
 *   create      – nur bei uns (z. B. aus HubSpot), angemeldet → in Photovate anlegen (Quelle „Newsletter Hubspot“)
 *   review      – wie create, aber die E-Mail steht in Photovate bereits als weitere Adresse eines Kontakts
 *                 → möglicher Doppelgänger, erst prüfen statt anlegen
 *   flag_no_consent – Haken gesetzt, bei uns aber keine Einwilligung (nur Hinweis, keine Änderung)
 *   excluded    – im Admin manuell „nicht übertragen“ (writeback_excluded_at) – fällt aus allen anderen heraus
 */

export const WRITEBACK_CATEGORIES = ["set_flag", "clear_flag", "create", "review", "flag_no_consent", "excluded"] as const;
export type WritebackCategory = (typeof WRITEBACK_CATEGORIES)[number];

export const WRITEBACK_SOURCE_NAME = "Newsletter Hubspot";

/** E-Mails, die in Photovate als (weitere) Adresse eines Kontakts vorkommen. */
const PV_EMAILS = `SELECT lower(e.value) FROM contacts p, json_each(p.attributes, '$.crm.emails') e
                   WHERE p.photovate_id IS NOT NULL AND p.crm_deleted_at IS NULL`;

const INCLUDED = `c.writeback_excluded_at IS NULL`;

const SUPPRESSED = `EXISTS (SELECT 1 FROM suppressions s WHERE s.channel = 'email' AND s.address = c.email)`;

/** WHERE-Bedingung je Kategorie (Tabellenalias c = contacts). */
export const WRITEBACK_WHERE: Record<WritebackCategory, string> = {
  set_flag: `c.photovate_id IS NOT NULL AND c.crm_deleted_at IS NULL AND c.status = 'subscribed'
             AND c.crm_newsletter_flag = 0 AND NOT ${SUPPRESSED} AND ${INCLUDED}`,
  clear_flag: `c.photovate_id IS NOT NULL AND c.crm_deleted_at IS NULL AND c.crm_newsletter_flag = 1
               AND (c.status IN ('unsubscribed','bounced','complained') OR ${SUPPRESSED}) AND ${INCLUDED}`,
  create: `c.photovate_id IS NULL AND c.status = 'subscribed' AND c.email IS NOT NULL AND NOT ${SUPPRESSED}
           AND c.email NOT IN (${PV_EMAILS}) AND ${INCLUDED}`,
  review: `c.photovate_id IS NULL AND c.status = 'subscribed' AND c.email IS NOT NULL AND NOT ${SUPPRESSED}
           AND c.email IN (${PV_EMAILS}) AND ${INCLUDED}`,
  flag_no_consent: `c.photovate_id IS NOT NULL AND c.crm_deleted_at IS NULL AND c.crm_newsletter_flag = 1
                    AND c.status IN ('none','pending') AND NOT ${SUPPRESSED} AND ${INCLUDED}`,
  excluded: `c.writeback_excluded_at IS NOT NULL`,
};

export async function writebackCounts(db: D1Database): Promise<Record<WritebackCategory, number>> {
  const parts = WRITEBACK_CATEGORIES.map((k) => `(SELECT COUNT(*) FROM contacts c WHERE ${WRITEBACK_WHERE[k]}) AS "${k}"`);
  const row = await db.prepare(`SELECT ${parts.join(", ")}`).first<Record<WritebackCategory, number>>();
  return Object.fromEntries(WRITEBACK_CATEGORIES.map((k) => [k, row?.[k] ?? 0])) as Record<WritebackCategory, number>;
}

export interface WritebackItem {
  id: string;
  photovate_id: string | null;
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  email: string | null;
  status: string;
  source: string | null;
  crm_newsletter_flag: number;
  writeback_excluded_at: string | null;
  writeback_excluded_by: string | null;
  /** Nur bei review: Photovate-Kontakte, bei denen die E-Mail als weitere Adresse steht. */
  matches?: { photovate_id: string; name: string }[];
}

export async function writebackList(
  db: D1Database,
  category: WritebackCategory,
  limit: number,
  offset: number,
  q = "",
): Promise<{ items: WritebackItem[]; total: number }> {
  let where = WRITEBACK_WHERE[category];
  const binds: string[] = [];
  const query = q.trim().toLowerCase();
  if (query) {
    // instr statt LIKE (D1 begrenzt LIKE-Muster auf 50 Bytes)
    where = `(${where}) AND (instr(lower(coalesce(c.email,'')), ?) > 0
              OR instr(lower(coalesce(c.first_name,'') || ' ' || coalesce(c.last_name,'')), ?) > 0
              OR instr(lower(coalesce(c.company,'')), ?) > 0)`;
    binds.push(query, query, query);
  }
  const [rows, total] = await Promise.all([
    db
      .prepare(
        `SELECT c.id, c.photovate_id, c.first_name, c.last_name, c.company, c.email, c.status, c.source, c.crm_newsletter_flag,
                c.writeback_excluded_at, c.writeback_excluded_by
         FROM contacts c WHERE ${where}
         ORDER BY coalesce(c.last_name, c.company, c.email, '') COLLATE NOCASE, c.id LIMIT ? OFFSET ?`,
      )
      .bind(...binds, limit, offset)
      .all<WritebackItem>(),
    db.prepare(`SELECT COUNT(*) AS n FROM contacts c WHERE ${where}`).bind(...binds).first<{ n: number }>(),
  ]);
  const items = rows.results;

  if (category === "review" && items.length) {
    const emails = items.map((i) => i.email!);
    const res = await db
      .prepare(
        `SELECT lower(e.value) AS email, p.photovate_id,
                trim(coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'') || CASE WHEN p.company IS NOT NULL THEN ' (' || p.company || ')' ELSE '' END) AS name
         FROM contacts p, json_each(p.attributes, '$.crm.emails') e
         WHERE p.photovate_id IS NOT NULL AND p.crm_deleted_at IS NULL AND lower(e.value) IN (${emails.map(() => "?").join(",")})`,
      )
      .bind(...emails)
      .all<{ email: string; photovate_id: string; name: string }>();
    for (const i of items) i.matches = res.results.filter((m) => m.email === i.email).map(({ photovate_id, name }) => ({ photovate_id, name }));
  }
  return { items, total: total?.n ?? 0 };
}

export const MAX_IDS = 200;

/** Gültige Kontakt-IDs aus dem Anfrage-Body (ULIDs), höchstens MAX_IDS. */
export function sanitizeIds(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_IDS) return null;
  const ids = v.filter((x): x is string => typeof x === "string" && /^[0-9A-Za-z]{10,40}$/.test(x));
  return ids.length === v.length ? [...new Set(ids)] : null;
}

/** Von der Rückübertragung ausschließen bzw. wieder aufnehmen. */
export async function setWritebackExcluded(db: D1Database, ids: string[], excluded: boolean, by: string, now: string): Promise<number> {
  let changed = 0;
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const marks = part.map(() => "?").join(",");
    const res = excluded
      ? await db
          .prepare(`UPDATE contacts SET writeback_excluded_at = ?, writeback_excluded_by = ?, updated_at = ? WHERE id IN (${marks}) AND writeback_excluded_at IS NULL`)
          .bind(now, by, now, ...part)
          .run()
      : await db
          .prepare(`UPDATE contacts SET writeback_excluded_at = NULL, writeback_excluded_by = NULL, updated_at = ? WHERE id IN (${marks}) AND writeback_excluded_at IS NOT NULL`)
          .bind(now, ...part)
          .run();
    changed += res.meta.changes ?? 0;
  }
  return changed;
}

/**
 * Löscht Kontakte, die es NUR bei uns gibt (ohne Photovate-ID) – samt Einwilligungen und Tags (CASCADE).
 * Photovate-Kontakte werden nie gelöscht (der Abgleich würde sie wieder anlegen).
 * Protokolliert je Kontakt ein Ereignis ohne Personendaten.
 */
/**
 * „Löschen“ in den Listen (Wunsch des Nutzers 2026-12-09):
 * - Kontakte nur bei uns (ohne photovate_id) werden samt Einwilligungen gelöscht.
 * - Photovate-Kontakte kann man bei uns nicht löschen (der Abgleich legt sie wieder an). Bei ihnen wird
 *   nur die Einwilligung entfernt: Status none, Einwilligung „revoked“ (method admin). KEINE Sperrliste
 *   (Entscheidung des Nutzers) → erneute Anmeldung über das Formular möglich. Verlauf bleibt als Nachweis.
 */
export async function removeContacts(
  db: D1Database,
  ids: string[],
  by: string,
  now: string,
): Promise<{ deleted: number; consentRemoved: number; skipped: number }> {
  let deleted = 0;
  let consentRemoved = 0;
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const marks = part.map(() => "?").join(",");
    const rows = await db
      .prepare(`SELECT id, status, source, email, photovate_id FROM contacts WHERE id IN (${marks})`)
      .bind(...part)
      .all<{ id: string; status: string; source: string | null; email: string | null; photovate_id: string | null }>();
    const local = rows.results.filter((r) => r.photovate_id === null);
    const crm = rows.results.filter((r) => r.photovate_id !== null);
    const stmts: D1PreparedStatement[] = [];
    for (const r of local) {
      stmts.push(
        db
          .prepare(`INSERT INTO events (id, type, channel, contact_id, data, occurred_at, created_at) VALUES (?, 'contact.deleted', NULL, NULL, ?, ?, ?)`)
          .bind(newId(), JSON.stringify({ contactId: r.id, status: r.status, source: r.source, by, reason: "admin_writeback_review" }), now, now),
      );
    }
    if (local.length) {
      // Dateien aus WhatsApp-Gesprächen dieser Kontakte mitlöschen (Takt entfernt sie aus dem Bucket).
      stmts.push(purgeContactMediaStmt(db, local.map((r) => r.id), now));
      const delMarks = local.map(() => "?").join(",");
      stmts.push(db.prepare(`DELETE FROM contacts WHERE id IN (${delMarks}) AND photovate_id IS NULL`).bind(...local.map((r) => r.id)));
    }
    for (const r of crm) {
      if (r.status !== "subscribed" && r.status !== "pending") continue; // keine Einwilligung zu entfernen
      stmts.push(
        db
          .prepare(
            `INSERT INTO consents (id, contact_id, channel, purpose, action, method, source, occurred_at, details)
             VALUES (?, ?, 'email', 'newsletter', 'revoked', 'admin', 'admin_list', ?, ?)`,
          )
          .bind(newId(), r.id, now, JSON.stringify({ by })),
        db
          .prepare(`UPDATE contacts SET status = 'none', updated_at = ? WHERE id = ? AND status IN ('pending', 'subscribed')`)
          .bind(now, r.id),
        db
          .prepare(`INSERT INTO events (id, type, channel, contact_id, data, occurred_at, created_at) VALUES (?, 'contact.consent_removed', 'email', ?, ?, ?, ?)`)
          .bind(newId(), r.id, JSON.stringify({ previousStatus: r.status, by }), now, now),
      );
    }
    if (stmts.length) await db.batch(stmts);
    deleted += local.length;
    consentRemoved += crm.filter((r) => r.status === "subscribed" || r.status === "pending").length;
  }
  return { deleted, consentRemoved, skipped: ids.length - deleted - consentRemoved };
}
