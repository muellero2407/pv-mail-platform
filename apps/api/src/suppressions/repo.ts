import { normalizeAddress, type Channel, type SuppressionReason } from "@pv/shared";
import { newId } from "../lib/ids.js";
import { nowIso } from "../lib/time.js";

export interface Suppression {
  id: string;
  channel: Channel;
  address: string;
  reason: SuppressionReason;
  source: string | null;
  created_at: string;
}

export async function findSuppression(
  db: D1Database,
  channel: Channel,
  address: string,
): Promise<Suppression | null> {
  return db
    .prepare(`SELECT id, channel, address, reason, source, created_at FROM suppressions WHERE channel = ? AND address = ?`)
    .bind(channel, normalizeAddress(channel, address))
    .first<Suppression>();
}

export async function isSuppressed(db: D1Database, channel: Channel, address: string): Promise<boolean> {
  return (await findSuppression(db, channel, address)) !== null;
}

/**
 * Trägt eine Adresse in die Sperrliste ein. Idempotent: Existiert der Eintrag schon,
 * bleibt der erste Grund erhalten – außer eine Beschwerde/Hardbounce ersetzt eine Abmeldung,
 * damit die schwerwiegendere Ursache sichtbar ist.
 */
export function addSuppressionStmt(
  db: D1Database,
  input: { channel: Channel; address: string; reason: SuppressionReason; source: string; details?: unknown },
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO suppressions (id, channel, address, reason, source, details, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (channel, address) DO UPDATE SET
         reason = excluded.reason,
         source = excluded.source,
         details = excluded.details
       WHERE suppressions.reason IN ('unsubscribe', 'manual')
         AND excluded.reason IN ('hard_bounce', 'complaint')`,
    )
    .bind(
      newId(),
      input.channel,
      normalizeAddress(input.channel, input.address),
      input.reason,
      input.source,
      JSON.stringify(input.details ?? {}),
      nowIso(),
    );
}

export async function addSuppression(
  db: D1Database,
  input: Parameters<typeof addSuppressionStmt>[1],
): Promise<void> {
  await addSuppressionStmt(db, input).run();
}
