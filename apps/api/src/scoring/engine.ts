/**
 * Lead-Scoring (siehe packages/shared/src/scoring.ts).
 *
 * Ablauf im Minutentakt (`runScoringTick`, nur Admin-Worker):
 * 1. Aufnahme: neue Ereignisse (ab Cursor) → `score_points` (je Aktion eine Zeile, dedupe_key verhindert Doppelzählung).
 *    Klicks/Interessen/Öffnungen erst nach kurzer Wartezeit, weil eine Scanner-Serie sie binnen 2 s als automatisch umschreibt.
 *    Beim ersten Einschalten werden die letzten `windowDays` Tage nachgeholt (ohne „heiß“-Meldungen für alte Aktionen).
 * 2. Neuberechnung der betroffenen Kontakte (Punkte × aktuelle Punktwerte, nur innerhalb des Zeitfensters).
 * 3. Verfall: Kontakte mit Punkten werden spätestens alle 6 h neu berechnet; nach Änderung der Einstellungen alle.
 * Wird ein Kontakt durch eine NEUE Aktion heiß → Ereignis `contact.score_hot` (Auslöser für Automationen).
 */
import { computeScore, DEFAULT_SCORING, normalizeScoring, SCORE_RULES, scoreLevel, type ScoreLevel, type ScoreRule, type ScoringSettings } from "@pv/shared";
import type { Env } from "../env.js";
import { insertEventStmt } from "../lib/events.js";
import { newId } from "../lib/ids.js";

const KEY = "scoring";
const CURSOR_KEY = "scoring_cursor";
/** Klick-Serien werden binnen 2 s umgeschrieben, Interessen ggf. gelöscht → erst danach zählen. */
const SETTLE_MS = 20_000;
const INTAKE_LIMIT = 300;
const RECOMPUTE_LIMIT = 200;
const STALE_MS = 6 * 3_600_000;
/** „Heiß“ melden nur, wenn die auslösende Aktion frisch ist (nicht beim Nachholen alter Daten). */
const HOT_RECENT_MS = 24 * 3_600_000;
/** Punkte älter als das größtmögliche Zeitfenster werden gelöscht. */
const PURGE_DAYS = 400;
const CHUNK = 50;

export async function loadScoringSettings(db: D1Database): Promise<ScoringSettings> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(KEY).first<{ value: string }>();
  if (!row) return { ...DEFAULT_SCORING, points: { ...DEFAULT_SCORING.points } };
  try {
    return normalizeScoring(JSON.parse(row.value));
  } catch {
    return { ...DEFAULT_SCORING, points: { ...DEFAULT_SCORING.points } };
  }
}

const upsert = `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
  ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`;

/** Speichert Einstellungen; alle Kontakte mit Punkten werden danach neu berechnet. Erstes Einschalten → Nachholen ab windowDays. */
export async function saveScoringSettings(db: D1Database, s: ScoringSettings, by: string, now = new Date()): Promise<void> {
  const iso = now.toISOString();
  const stmts = [
    db.prepare(upsert).bind(KEY, JSON.stringify(s), iso, by),
    db.prepare(`UPDATE contacts SET score_updated_at = '' WHERE id IN (SELECT DISTINCT contact_id FROM score_points)`),
  ];
  if (s.enabled) {
    const from = new Date(now.getTime() - s.windowDays * 86_400_000).toISOString();
    stmts.push(
      db
        .prepare(`INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO NOTHING`)
        .bind(CURSOR_KEY, `${from}|`, iso, by),
    );
  }
  await db.batch(stmts);
}

export async function scoringCursor(db: D1Database): Promise<string | null> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(CURSOR_KEY).first<{ value: string }>();
  return row ? row.value.split("|")[0]! : null;
}

// ---------------------------------------------------------------------------
// Aufnahme
// ---------------------------------------------------------------------------

interface EventRow {
  id: string;
  type: string;
  contact_id: string;
  message_id: string | null;
  campaign_id: string | null;
  data: string;
  occurred_at: string;
  created_at: string;
}

/** Welche Regel ein Ereignis zählt (mit Dedupe-Schlüssel) – oder null. */
export function pointFor(e: Pick<EventRow, "id" | "type" | "message_id" | "data">): { rule: ScoreRule; key: string } | null {
  let d: { isTest?: unknown; leadId?: unknown; source?: unknown; auto?: unknown; interest?: unknown } = {};
  try {
    d = JSON.parse(e.data) as typeof d;
  } catch {
    return null;
  }
  switch (e.type) {
    case "lead.received":
      return d.isTest || typeof d.leadId !== "string" ? null : { rule: "lead", key: `lead:${d.leadId}` };
    case "contact.subscribed":
      return d.source === "form" ? { rule: "subscribed", key: `subscribed:${e.id}` } : null;
    case "email.click":
      return d.auto || !e.message_id ? null : { rule: "click", key: `click:${e.message_id}` };
    case "email.open":
      return d.auto || !e.message_id ? null : { rule: "open", key: `open:${e.message_id}` };
    case "contact.interest":
      return typeof d.interest === "string" && e.message_id ? { rule: "interest", key: `interest:${e.message_id}:${d.interest.toLowerCase()}` } : null;
    case "email.unsubscribed":
      return { rule: "unsubscribed", key: `unsubscribed:${e.message_id ?? e.id}` };
    default:
      return null;
  }
}

const TYPES = ["lead.received", "contact.subscribed", "email.click", "email.open", "contact.interest", "email.unsubscribed"];

/** Neue Ereignisse aufnehmen. Liefert die Kontakte, die neue Punkte bekommen haben (mit „frisch“-Kennzeichen). */
export async function intakeScoreEvents(db: D1Database, settings: ScoringSettings, now = new Date()): Promise<Map<string, boolean>> {
  const iso = now.toISOString();
  const raw = (await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(CURSOR_KEY).first<{ value: string }>())?.value;
  const [cAt, cId] = (raw ?? `${new Date(now.getTime() - settings.windowDays * 86_400_000).toISOString()}|`).split("|") as [string, string?];
  const until = new Date(now.getTime() - SETTLE_MS).toISOString();
  const events = await db
    .prepare(
      `SELECT id, type, contact_id, message_id, campaign_id, data, occurred_at, created_at FROM events
       WHERE (created_at > ? OR (created_at = ? AND id > ?)) AND created_at <= ?
         AND contact_id IS NOT NULL AND type IN (${TYPES.map(() => "?").join(", ")})
       ORDER BY created_at, id LIMIT ?`,
    )
    .bind(cAt, cAt, cId ?? "", until, ...TYPES, INTAKE_LIMIT)
    .all<EventRow>();
  const touched = new Map<string, boolean>();
  const rows = events.results;
  const items: { e: EventRow; p: { rule: ScoreRule; key: string } }[] = [];
  for (const e of rows) {
    const p = pointFor(e);
    if (p) items.push({ e, p });
  }
  for (let i = 0; i < items.length; i += CHUNK) {
    const part = items.slice(i, i + CHUNK);
    const res = await db.batch(
      part.map(({ e, p }) =>
        db
          .prepare(
            `INSERT OR IGNORE INTO score_points (id, contact_id, rule, dedupe_key, event_id, campaign_id, occurred_at, created_at)
             SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM contacts WHERE id = ?)`,
          )
          .bind(newId(), e.contact_id, p.rule, p.key, e.id, e.campaign_id, e.occurred_at, iso, e.contact_id),
      ),
    );
    part.forEach(({ e }, j) => {
      if (!res[j]?.meta.changes) return;
      const fresh = now.getTime() - Date.parse(e.occurred_at) <= HOT_RECENT_MS;
      touched.set(e.contact_id, (touched.get(e.contact_id) ?? false) || fresh);
    });
  }
  const last = rows[rows.length - 1];
  if (last) await db.prepare(upsert).bind(CURSOR_KEY, `${last.created_at}|${last.id}`, iso, "system").run();
  else if (!raw) await db.prepare(upsert).bind(CURSOR_KEY, `${cAt}|`, iso, "system").run();
  return touched;
}

// ---------------------------------------------------------------------------
// Neuberechnung
// ---------------------------------------------------------------------------

export interface ScoreChange {
  contactId: string;
  score: number;
  level: ScoreLevel;
  becameHot: boolean;
}

/** Berechnet die Punktzahl der Kontakte neu. emit: Kontakte, für die „heiß“ gemeldet werden darf. */
export async function recomputeScores(db: D1Database, settings: ScoringSettings, contactIds: string[], emit: Set<string>, now = new Date()): Promise<ScoreChange[]> {
  const iso = now.toISOString();
  const cutoff = new Date(now.getTime() - settings.windowDays * 86_400_000).toISOString();
  const out: ScoreChange[] = [];
  for (let i = 0; i < contactIds.length; i += CHUNK) {
    const ids = contactIds.slice(i, i + CHUNK);
    const ph = ids.map(() => "?").join(", ");
    const [counts, contacts] = await db.batch([
      db
        .prepare(`SELECT contact_id, rule, COUNT(*) AS n FROM score_points WHERE contact_id IN (${ph}) AND occurred_at >= ? GROUP BY contact_id, rule`)
        .bind(...ids, cutoff),
      db
        .prepare(
          `SELECT id, score, score_level, EXISTS (SELECT 1 FROM crm_deals d WHERE d.contact_id = contacts.id AND d.crm_deleted_at IS NULL) AS has_deal
           FROM contacts WHERE id IN (${ph})`,
        )
        .bind(...ids),
    ]);
    const byContact = new Map<string, Partial<Record<ScoreRule, number>>>();
    for (const r of counts!.results as { contact_id: string; rule: string; n: number }[]) {
      if (!(SCORE_RULES as readonly string[]).includes(r.rule)) continue;
      const m = byContact.get(r.contact_id) ?? {};
      m[r.rule as ScoreRule] = r.n;
      byContact.set(r.contact_id, m);
    }
    const stmts: D1PreparedStatement[] = [];
    for (const c of contacts!.results as { id: string; score: number; score_level: string; has_deal: number }[]) {
      const score = computeScore(byContact.get(c.id) ?? {}, settings);
      const level = scoreLevel(score, settings);
      const becameHot = level === "hot" && c.score_level !== "hot";
      stmts.push(
        db
          .prepare(
            `UPDATE contacts SET score = ?, score_level = ?, score_updated_at = ?,
               score_hot_at = CASE WHEN ? THEN ? WHEN ? = 'hot' THEN score_hot_at ELSE NULL END
             WHERE id = ?`,
          )
          .bind(score, level, iso, becameHot ? 1 : 0, iso, level, c.id),
      );
      if (becameHot && emit.has(c.id) && !(settings.skipWithDeal && c.has_deal)) {
        stmts.push(insertEventStmt(db, { type: "contact.score_hot", contactId: c.id, data: { score, hot: settings.hot }, occurredAt: iso }));
      }
      out.push({ contactId: c.id, score, level, becameHot });
    }
    if (stmts.length) await db.batch(stmts);
  }
  return out;
}

/** Kontakte, deren Punktzahl veraltet ist (Verfall, geänderte Einstellungen). */
async function staleContacts(db: D1Database, now: Date, limit = RECOMPUTE_LIMIT): Promise<string[]> {
  // Zwei Abfragen über Teilindizes statt eines Vollscans (D1 zählt jede gelesene Zeile, der Takt läuft jede Minute):
  // '' = Neuberechnung angefordert (idx_contacts_score_marked), aktive Punktzahlen für den Verfall (idx_contacts_score_active).
  const marked = await db.prepare(`SELECT id FROM contacts WHERE score_updated_at = '' LIMIT ?`).bind(limit).all<{ id: string }>();
  const ids = new Set(marked.results.map((x) => x.id));
  if (ids.size < limit) {
    const decay = await db
      .prepare(`SELECT id FROM contacts WHERE (score <> 0 OR score_level <> 'cold') AND score_updated_at < ? LIMIT ?`)
      .bind(new Date(now.getTime() - STALE_MS).toISOString(), limit - ids.size)
      .all<{ id: string }>();
    for (const r of decay.results) ids.add(r.id);
  }
  return [...ids];
}

export async function runScoringTick(env: Env, now = new Date()): Promise<{ intake: number; recomputed: number }> {
  if (env.WORKER_ROLE === "public") return { intake: 0, recomputed: 0 };
  const db = env.DB;
  const settings = await loadScoringSettings(db);
  if (!settings.enabled) return { intake: 0, recomputed: 0 };
  const touched = await intakeScoreEvents(db, settings, now);
  const fresh = new Set([...touched].filter(([, f]) => f).map(([id]) => id));
  let recomputed = 0;
  if (touched.size) recomputed += (await recomputeScores(db, settings, [...touched.keys()], fresh, now)).length;
  const stale = (await staleContacts(db, now)).filter((id) => !touched.has(id));
  if (stale.length) recomputed += (await recomputeScores(db, settings, stale, new Set(), now)).length;
  await db.prepare(`DELETE FROM score_points WHERE occurred_at < ?`).bind(new Date(now.getTime() - PURGE_DAYS * 86_400_000).toISOString()).run();
  return { intake: touched.size, recomputed };
}

/** Aufschlüsselung für das Kontaktfenster. */
export async function scoreBreakdown(db: D1Database, contactId: string, settings: ScoringSettings, now = new Date()) {
  const cutoff = new Date(now.getTime() - settings.windowDays * 86_400_000).toISOString();
  const r = await db
    .prepare(
      `SELECT rule, COUNT(*) AS n, MAX(occurred_at) AS last FROM score_points WHERE contact_id = ? AND occurred_at >= ? GROUP BY rule`,
    )
    .bind(contactId, cutoff)
    .all<{ rule: string; n: number; last: string }>();
  return r.results
    .filter((x) => (SCORE_RULES as readonly string[]).includes(x.rule))
    .map((x) => ({ rule: x.rule as ScoreRule, count: x.n, points: x.n * settings.points[x.rule as ScoreRule], last: x.last }))
    .sort((a, b) => b.points - a.points);
}
