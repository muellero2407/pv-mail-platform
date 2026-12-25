import type { Channel } from "@pv/shared";
import { insertEventStmt } from "../lib/events.js";
import { newId } from "../lib/ids.js";
import { nowIso } from "../lib/time.js";
import { addSuppressionStmt } from "../suppressions/repo.js";

export type UnsubscribeMethod = "one_click" | "unsubscribe_page";

export interface UnsubscribeResult {
  found: boolean;
  alreadyUnsubscribed: boolean;
}

/**
 * Meldet den Empfänger einer Nachricht ab. Idempotent.
 * - Adresse kommt auf die Sperrliste (Grund: unsubscribe)
 * - Kontakt-Status → unsubscribed (bounced/complained bleiben unverändert)
 * - Widerruf wird im Einwilligungsprotokoll festgehalten
 */
export async function unsubscribeByMessage(
  db: D1Database,
  messageId: string,
  method: UnsubscribeMethod,
  meta: { ip?: string | null; userAgent?: string | null; reason?: string | null } = {},
): Promise<UnsubscribeResult> {
  const msg = await db
    .prepare(`SELECT id, channel, address, contact_id, campaign_id FROM messages WHERE id = ?`)
    .bind(messageId)
    .first<{ id: string; channel: Channel; address: string; contact_id: string | null; campaign_id: string | null }>();
  if (!msg) return { found: false, alreadyUnsubscribed: false };

  const existing = await db
    .prepare(`SELECT reason FROM suppressions WHERE channel = ? AND address = ?`)
    .bind(msg.channel, msg.address)
    .first<{ reason: string }>();
  if (existing) return { found: true, alreadyUnsubscribed: true };

  const now = nowIso();
  const stmts: D1PreparedStatement[] = [
    addSuppressionStmt(db, {
      channel: msg.channel,
      address: msg.address,
      reason: "unsubscribe",
      source: method,
      details: { messageId: msg.id },
    }),
    insertEventStmt(db, {
      type: `${msg.channel}.unsubscribed`,
      channel: msg.channel,
      contactId: msg.contact_id,
      messageId: msg.id,
      campaignId: msg.campaign_id,
      data: meta.reason ? { method, reason: meta.reason } : { method },
    }),
  ];
  if (msg.contact_id) {
    stmts.push(
      db
        .prepare(
          `UPDATE contacts SET status = 'unsubscribed', updated_at = ?
           WHERE id = ? AND status IN ('none', 'pending', 'subscribed')`,
        )
        .bind(now, msg.contact_id),
      db
        .prepare(
          `INSERT INTO consents (id, contact_id, channel, purpose, action, method, source, ip_address, user_agent, occurred_at)
           VALUES (?, ?, ?, 'newsletter', 'revoked', ?, ?, ?, ?, ?)`,
        )
        .bind(newId(), msg.contact_id, msg.channel, method, `message:${msg.id}`, meta.ip ?? null, meta.userAgent ?? null, now),
    );
  }
  await db.batch(stmts);
  return { found: true, alreadyUnsubscribed: false };
}
