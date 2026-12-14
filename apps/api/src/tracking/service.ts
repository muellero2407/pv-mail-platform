/**
 * Speichert Öffnungen und Klicks aus den Newsletter-Links (Phase 4d).
 * Echte (menschliche) Aktionen und automatische Abrufe (Apple-Vorabladen, Link-Scanner) werden getrennt erfasst.
 * Ein echter Klick auf einen Link mit „Interesse“ setzt beim Kontakt das Merkmal „Interesse: …“.
 */
import { insertEventStmt } from "../lib/events.js";
import { newId } from "../lib/ids.js";
import { interestTagName, isAutomaticClick, isAutomaticOpen, type RequestInfo } from "./links.js";
import { classifyUserAgent } from "./ua.js";

/** Abgeleitete Merkmale für die Auswertung (Gerät, System, Programm, Region) – ohne User-Agent/IP. */
const traits = (info: RequestInfo) => ({ ...classifyUserAgent(info.userAgent), geo: info.region ?? null });

/** Klicks verschiedener Links derselben Mail innerhalb dieser Zeit gelten als Scanner-Serie. */
const BURST_MS = 2_000;

interface TrackedMessage {
  id: string;
  kind: string;
  campaign_id: string | null;
  contact_id: string | null;
  sent_at: string | null;
  campaign_name: string | null;
}

async function loadMessage(db: D1Database, messageId: string): Promise<TrackedMessage | null> {
  return db
    .prepare(
      `SELECT m.id, m.kind, m.campaign_id, m.contact_id, m.sent_at, c.name AS campaign_name
       FROM messages m LEFT JOIN campaigns c ON c.id = m.campaign_id WHERE m.id = ? AND m.kind IN ('campaign', 'automation')`,
    )
    .bind(messageId)
    .first<TrackedMessage>();
}

export async function recordOpen(db: D1Database, messageId: string, info: RequestInfo, now = new Date()): Promise<void> {
  const m = await loadMessage(db, messageId);
  if (!m) return;
  const iso = now.toISOString();
  const auto = isAutomaticOpen(info);
  const col = auto ? "auto_opened_at" : "opened_at";
  const r = await db.prepare(`UPDATE messages SET ${col} = ? WHERE id = ? AND ${col} IS NULL`).bind(iso, m.id).run();
  // Nur die erste Öffnung je Art als Ereignis (Quote = eindeutige Öffnungen, Tabelle bleibt klein).
  if (r.meta.changes) {
    await insertEventStmt(db, {
      type: "email.open",
      channel: "email",
      contactId: m.contact_id,
      messageId: m.id,
      campaignId: m.campaign_id,
      data: { auto, ...traits(info) },
      occurredAt: iso,
    }).run();
  }
}

export interface ClickResult {
  url: string;
  campaignName: string | null;
  medium: "newsletter" | "automation";
  contactId: string | null;
}

/** Liefert das Ziel des Links (nur aus campaign_links – kein offener Redirect) oder null. */
export async function recordClick(db: D1Database, messageId: string, idx: number, info: RequestInfo, now = new Date()): Promise<ClickResult | null> {
  const m = await loadMessage(db, messageId);
  if (!m?.campaign_id) return null;
  const link = await db
    .prepare(`SELECT url, interest FROM campaign_links WHERE campaign_id = ? AND idx = ?`)
    .bind(m.campaign_id, idx)
    .first<{ url: string; interest: string | null }>();
  if (!link) return null;
  // HEAD-Anfragen (Scanner prüfen nur das Ziel) nicht speichern, nur weiterleiten.
  const result: ClickResult = { url: link.url, campaignName: m.campaign_name, medium: m.kind === "automation" ? "automation" : "newsletter", contactId: m.contact_id ?? null };
  if (info.method === "HEAD") return result;

  const iso = now.toISOString();
  const windowStart = new Date(now.getTime() - BURST_MS).toISOString();
  const recent = await db
    .prepare(`SELECT id, data FROM events WHERE message_id = ? AND type = 'email.click' AND occurred_at >= ?`)
    .bind(m.id, windowStart)
    .all<{ id: string; data: string }>();
  const burst = recent.results.some((e) => {
    try {
      return (JSON.parse(e.data) as { link?: number }).link !== idx;
    } catch {
      return false;
    }
  });
  const msSinceSent = m.sent_at ? now.getTime() - Date.parse(m.sent_at) : null;
  const auto = isAutomaticClick(info, msSinceSent, burst);

  const stmts: D1PreparedStatement[] = [];
  if (auto) {
    stmts.push(db.prepare(`UPDATE messages SET auto_clicked_at = COALESCE(auto_clicked_at, ?) WHERE id = ?`).bind(iso, m.id));
    if (burst) stmts.push(...(await undoBurst(db, m, recent.results, windowStart, iso)));
  } else {
    stmts.push(
      db
        .prepare(`UPDATE messages SET clicked_at = COALESCE(clicked_at, ?), opened_at = COALESCE(opened_at, ?) WHERE id = ?`)
        .bind(iso, iso, m.id),
    );
  }
  stmts.push(
    insertEventStmt(db, {
      type: "email.click",
      channel: "email",
      contactId: m.contact_id,
      messageId: m.id,
      campaignId: m.campaign_id,
      data: { link: idx, auto, ...traits(info) },
      occurredAt: iso,
    }),
  );
  if (!auto && link.interest && m.contact_id) stmts.push(...(await interestStmts(db, m, link.interest, idx, iso)));
  await db.batch(stmts);
  return result;
}

/** Merkmal „Interesse: …“ anlegen (falls neu) und dem Kontakt zuordnen. */
async function interestStmts(db: D1Database, m: TrackedMessage, interest: string, idx: number, iso: string): Promise<D1PreparedStatement[]> {
  const name = interestTagName(interest);
  const existing = await db.prepare(`SELECT id FROM tags WHERE name = ?`).bind(name).first<{ id: string }>();
  const out: D1PreparedStatement[] = [];
  let tagId = existing?.id;
  if (!tagId) {
    tagId = newId();
    out.push(db.prepare(`INSERT OR IGNORE INTO tags (id, name, created_at) VALUES (?, ?, ?)`).bind(tagId, name, iso));
  }
  out.push(
    db
      .prepare(
        `INSERT OR IGNORE INTO contact_tags (contact_id, tag_id, created_at) SELECT ?, id, ? FROM tags WHERE name = ?`,
      )
      .bind(m.contact_id, iso, name),
  );
  out.push(
    insertEventStmt(db, {
      type: "contact.interest",
      channel: "email",
      contactId: m.contact_id,
      messageId: m.id,
      campaignId: m.campaign_id,
      data: { interest, link: idx },
      occurredAt: iso,
    }),
  );
  return out;
}

/**
 * Scanner-Serie erkannt: die vorherigen Klicks dieser Mail aus dem Zeitfenster nachträglich als automatisch werten
 * (Klick-Zeitpunkt zurücknehmen, in diesem Fenster gesetzte Interessen wieder entfernen).
 */
async function undoBurst(
  db: D1Database,
  m: TrackedMessage,
  recent: { id: string; data: string }[],
  windowStart: string,
  iso: string,
): Promise<D1PreparedStatement[]> {
  const out: D1PreparedStatement[] = [];
  for (const e of recent) {
    let d: { link?: number; auto?: boolean };
    try {
      d = JSON.parse(e.data);
    } catch {
      continue;
    }
    if (d.auto) continue;
    out.push(db.prepare(`UPDATE events SET data = ? WHERE id = ?`).bind(JSON.stringify({ ...d, auto: true }), e.id));
  }
  if (!out.length) return out;
  out.push(
    db
      .prepare(
        `UPDATE messages SET auto_clicked_at = COALESCE(auto_clicked_at, clicked_at),
           opened_at = CASE WHEN opened_at >= ? THEN NULL ELSE opened_at END,
           clicked_at = NULL
         WHERE id = ? AND clicked_at >= ?`,
      )
      .bind(windowStart, m.id, windowStart),
  );
  if (m.contact_id) {
    out.push(
      db
        .prepare(
          `DELETE FROM contact_tags WHERE contact_id = ? AND created_at >= ?
             AND tag_id IN (SELECT t.id FROM tags t WHERE t.name LIKE 'Interesse: %')`,
        )
        .bind(m.contact_id, windowStart),
    );
    out.push(
      db
        .prepare(`DELETE FROM events WHERE message_id = ? AND type = 'contact.interest' AND occurred_at >= ?`)
        .bind(m.id, windowStart),
    );
  }
  void iso;
  return out;
}
