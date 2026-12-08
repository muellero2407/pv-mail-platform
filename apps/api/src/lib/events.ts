import { newId } from "./ids.js";
import { nowIso } from "./time.js";

export interface EventInput {
  type: string;
  channel?: string | null;
  contactId?: string | null;
  messageId?: string | null;
  campaignId?: string | null;
  data?: unknown;
  occurredAt?: string;
}

export function insertEventStmt(db: D1Database, e: EventInput): D1PreparedStatement {
  const now = nowIso();
  return db
    .prepare(
      `INSERT INTO events (id, type, channel, contact_id, message_id, campaign_id, data, occurred_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      newId(),
      e.type,
      e.channel ?? null,
      e.contactId ?? null,
      e.messageId ?? null,
      e.campaignId ?? null,
      JSON.stringify(e.data ?? {}),
      e.occurredAt ?? now,
      now,
    );
}
