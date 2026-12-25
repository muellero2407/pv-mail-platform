/**
 * Newsletter-Einstellungen: Themenliste (settings "newsletter_topics") und Einstellungen je Kontakt
 * (contact_topic_optouts, contacts.newsletter_frequency / newsletter_paused_until).
 */
import { cleanPreferences, DEFAULT_TOPICS, PAUSE_DAYS, type NewsletterFrequency, type NewsletterTopic } from "@pv/shared";
import { insertEventStmt } from "../lib/events.js";

export async function loadTopics(db: D1Database): Promise<NewsletterTopic[]> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = 'newsletter_topics'`).first<{ value: string }>();
  if (!row) return DEFAULT_TOPICS.map((t) => ({ ...t }));
  try {
    const v = JSON.parse(row.value) as unknown;
    return Array.isArray(v) ? (v as NewsletterTopic[]).filter((t) => t && typeof t.id === "string" && typeof t.name === "string") : [];
  } catch {
    return DEFAULT_TOPICS.map((t) => ({ ...t }));
  }
}

export async function saveTopics(db: D1Database, list: NewsletterTopic[], by: string, now: string): Promise<void> {
  const keep = list.map((t) => t.id);
  const notIn = keep.length ? `topic_id NOT IN (${keep.map(() => "?").join(",")})` : "1";
  await db.batch([
    db
      .prepare(
        `INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('newsletter_topics', ?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      )
      .bind(JSON.stringify(list), now, by),
    // Entfernte Themen: Abwahlen löschen, Entwürfe werden „allgemein“; versendete Newsletter behalten die ID.
    db.prepare(`DELETE FROM contact_topic_optouts WHERE ${notIn}`).bind(...keep),
    db.prepare(`UPDATE campaigns SET topic_id = NULL WHERE topic_id IS NOT NULL AND status = 'draft' AND ${notIn}`).bind(...keep),
  ]);
}

export interface ContactPreferences {
  topicsOff: string[];
  frequency: NewsletterFrequency;
  pausedUntil: string | null;
  updatedAt: string | null;
}

export async function loadContactPreferences(db: D1Database, contactId: string): Promise<ContactPreferences | null> {
  const c = await db
    .prepare(`SELECT newsletter_frequency, newsletter_paused_until, preferences_updated_at FROM contacts WHERE id = ?`)
    .bind(contactId)
    .first<{ newsletter_frequency: string | null; newsletter_paused_until: string | null; preferences_updated_at: string | null }>();
  if (!c) return null;
  const off = await db.prepare(`SELECT topic_id FROM contact_topic_optouts WHERE contact_id = ? ORDER BY topic_id`).bind(contactId).all<{ topic_id: string }>();
  const freq = c.newsletter_frequency === "monthly" || c.newsletter_frequency === "quarterly" ? c.newsletter_frequency : "all";
  const paused = c.newsletter_paused_until && c.newsletter_paused_until > new Date().toISOString() ? c.newsletter_paused_until : null;
  return { topicsOff: off.results.map((r) => r.topic_id), frequency: freq, pausedUntil: paused, updatedAt: c.preferences_updated_at };
}

export interface PreferenceChange {
  topicsOff?: unknown;
  frequency?: unknown;
  /** true = 3 Monate pausieren, false = Pause beenden, undefined = unverändert. */
  pause?: boolean;
}

/**
 * Speichert die Einstellungen eines Kontakts. `by` = "recipient" (Einstellungsseite) oder E-Mail des Teams.
 * Ereignis `contact.preferences_updated` (ohne Personendaten).
 */
export async function saveContactPreferences(
  db: D1Database,
  contactId: string,
  change: PreferenceChange,
  meta: { by: string; messageId?: string | null; campaignId?: string | null; now?: Date },
): Promise<ContactPreferences> {
  const topics = await loadTopics(db);
  const p = cleanPreferences(change, topics);
  const now = meta.now ?? new Date();
  const iso = now.toISOString();
  const prev = await loadContactPreferences(db, contactId);
  let pausedUntil = prev?.pausedUntil ?? null;
  if (change.pause === true) pausedUntil = new Date(now.getTime() + PAUSE_DAYS * 86_400_000).toISOString();
  if (change.pause === false) pausedUntil = null;

  await db.batch([
    db
      .prepare(`UPDATE contacts SET newsletter_frequency = ?, newsletter_paused_until = ?, preferences_updated_at = ?, updated_at = ? WHERE id = ?`)
      .bind(p.frequency === "all" ? null : p.frequency, pausedUntil, iso, iso, contactId),
    db.prepare(`DELETE FROM contact_topic_optouts WHERE contact_id = ?`).bind(contactId),
    ...p.topicsOff.map((t) => db.prepare(`INSERT INTO contact_topic_optouts (contact_id, topic_id, created_at) VALUES (?, ?, ?)`).bind(contactId, t, iso)),
    insertEventStmt(db, {
      type: "contact.preferences_updated",
      channel: "email",
      contactId,
      messageId: meta.messageId ?? null,
      campaignId: meta.campaignId ?? null,
      data: { topicsOff: p.topicsOff, frequency: p.frequency, paused: !!pausedUntil, by: meta.by },
    }),
  ]);
  return { topicsOff: p.topicsOff, frequency: p.frequency, pausedUntil, updatedAt: iso };
}

/** Zahlen für Einstellungen → Newsletter-Themen. */
export async function preferenceStats(db: D1Database, days = 90) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const now = new Date().toISOString();
  const [perTopic, freq, paused, unsub, kept] = await Promise.all([
    db
      .prepare(
        `SELECT o.topic_id, COUNT(*) AS n FROM contact_topic_optouts o JOIN contacts c ON c.id = o.contact_id
         WHERE c.status = 'subscribed' OR c.marketing_basis = 'existing_customer' GROUP BY o.topic_id`,
      )
      .all<{ topic_id: string; n: number }>(),
    db
      .prepare(
        `SELECT newsletter_frequency AS f, COUNT(*) AS n FROM contacts WHERE newsletter_frequency IS NOT NULL
         AND (status = 'subscribed' OR marketing_basis = 'existing_customer') GROUP BY newsletter_frequency`,
      )
      .all<{ f: string; n: number }>(),
    db
      .prepare(`SELECT COUNT(*) AS n FROM contacts WHERE newsletter_paused_until > ? AND (status = 'subscribed' OR marketing_basis = 'existing_customer')`)
      .bind(now)
      .first<{ n: number }>(),
    db
      .prepare(`SELECT json_extract(data, '$.reason') AS reason, COUNT(*) AS n FROM events WHERE type = 'email.unsubscribed' AND occurred_at >= ? GROUP BY reason`)
      .bind(since)
      .all<{ reason: string | null; n: number }>(),
    // Wer im Zeitraum über die Seite Einstellungen gespeichert hat und heute noch angemeldet ist.
    db
      .prepare(
        `SELECT COUNT(DISTINCT e.contact_id) AS n FROM events e JOIN contacts c ON c.id = e.contact_id
         WHERE e.type = 'contact.preferences_updated' AND e.occurred_at >= ? AND json_extract(e.data, '$.by') = 'recipient'
           AND (c.status = 'subscribed' OR c.marketing_basis = 'existing_customer')
           AND NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.channel = 'email' AND s.address = c.email)`,
      )
      .bind(since)
      .first<{ n: number }>(),
  ]);
  return {
    days,
    topicsOff: Object.fromEntries(perTopic.results.map((r) => [r.topic_id, r.n])),
    frequency: Object.fromEntries(freq.results.map((r) => [r.f, r.n])),
    paused: paused?.n ?? 0,
    unsubscribeReasons: Object.fromEntries(unsub.results.map((r) => [r.reason ?? "none", r.n])),
    keptByPreferences: kept?.n ?? 0,
  };
}
