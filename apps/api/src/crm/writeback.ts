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
 */

export const WRITEBACK_CATEGORIES = ["set_flag", "clear_flag", "create", "review", "flag_no_consent"] as const;
export type WritebackCategory = (typeof WRITEBACK_CATEGORIES)[number];

export const WRITEBACK_SOURCE_NAME = "Newsletter Hubspot";

/** E-Mails, die in Photovate als (weitere) Adresse eines Kontakts vorkommen. */
const PV_EMAILS = `SELECT lower(e.value) FROM contacts p, json_each(p.attributes, '$.crm.emails') e
                   WHERE p.photovate_id IS NOT NULL AND p.crm_deleted_at IS NULL`;

const SUPPRESSED = `EXISTS (SELECT 1 FROM suppressions s WHERE s.channel = 'email' AND s.address = c.email)`;

/** WHERE-Bedingung je Kategorie (Tabellenalias c = contacts). */
export const WRITEBACK_WHERE: Record<WritebackCategory, string> = {
  set_flag: `c.photovate_id IS NOT NULL AND c.crm_deleted_at IS NULL AND c.status = 'subscribed'
             AND c.crm_newsletter_flag = 0 AND NOT ${SUPPRESSED}`,
  clear_flag: `c.photovate_id IS NOT NULL AND c.crm_deleted_at IS NULL AND c.crm_newsletter_flag = 1
               AND (c.status IN ('unsubscribed','bounced','complained') OR ${SUPPRESSED})`,
  create: `c.photovate_id IS NULL AND c.status = 'subscribed' AND c.email IS NOT NULL AND NOT ${SUPPRESSED}
           AND c.email NOT IN (${PV_EMAILS})`,
  review: `c.photovate_id IS NULL AND c.status = 'subscribed' AND c.email IS NOT NULL AND NOT ${SUPPRESSED}
           AND c.email IN (${PV_EMAILS})`,
  flag_no_consent: `c.photovate_id IS NOT NULL AND c.crm_deleted_at IS NULL AND c.crm_newsletter_flag = 1
                    AND c.status IN ('none','pending') AND NOT ${SUPPRESSED}`,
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
  /** Nur bei review: Photovate-Kontakte, bei denen die E-Mail als weitere Adresse steht. */
  matches?: { photovate_id: string; name: string }[];
}

export async function writebackList(
  db: D1Database,
  category: WritebackCategory,
  limit: number,
  offset: number,
): Promise<{ items: WritebackItem[]; total: number }> {
  const where = WRITEBACK_WHERE[category];
  const [rows, total] = await Promise.all([
    db
      .prepare(
        `SELECT c.id, c.photovate_id, c.first_name, c.last_name, c.company, c.email, c.status, c.source, c.crm_newsletter_flag
         FROM contacts c WHERE ${where}
         ORDER BY coalesce(c.last_name, c.company, c.email, '') COLLATE NOCASE, c.id LIMIT ? OFFSET ?`,
      )
      .bind(limit, offset)
      .all<WritebackItem>(),
    db.prepare(`SELECT COUNT(*) AS n FROM contacts c WHERE ${where}`).first<{ n: number }>(),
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
