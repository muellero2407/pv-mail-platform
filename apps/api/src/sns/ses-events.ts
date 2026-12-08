import { normalizeEmail } from "@pv/shared";
import { insertEventStmt } from "../lib/events.js";
import { nowIso } from "../lib/time.js";
import { addSuppressionStmt } from "../suppressions/repo.js";

/**
 * Verarbeitung von SES-Ereignissen, die über SNS ankommen.
 * Unterstützt beide Formate:
 * - Configuration-Set-Event-Destination: Feld `eventType` (Bounce, Complaint, Delivery, …)
 * - Identity-Notifications:             Feld `notificationType`
 */
interface SesEvent {
  eventType?: string;
  notificationType?: string;
  mail?: { messageId?: string; destination?: string[] };
  bounce?: {
    bounceType?: "Permanent" | "Transient" | "Undetermined";
    bounceSubType?: string;
    bouncedRecipients?: { emailAddress: string; diagnosticCode?: string; status?: string }[];
    timestamp?: string;
    feedbackId?: string;
  };
  complaint?: {
    complainedRecipients?: { emailAddress: string }[];
    complaintFeedbackType?: string;
    timestamp?: string;
    feedbackId?: string;
  };
  delivery?: { timestamp?: string; recipients?: string[] };
}

export interface SesEventResult {
  type: string;
  suppressed: string[];
}

export async function handleSesEvent(db: D1Database, rawMessage: string): Promise<SesEventResult> {
  let ev: SesEvent;
  try {
    ev = JSON.parse(rawMessage) as SesEvent;
  } catch {
    return { type: "invalid", suppressed: [] };
  }
  const type = ev.eventType ?? ev.notificationType ?? "unknown";
  const providerMessageId = ev.mail?.messageId ?? null;
  const message = providerMessageId
    ? await db
        .prepare(`SELECT id, contact_id, campaign_id FROM messages WHERE provider = 'ses' AND provider_message_id = ?`)
        .bind(providerMessageId)
        .first<{ id: string; contact_id: string | null; campaign_id: string | null }>()
    : null;
  const ref = {
    channel: "email",
    messageId: message?.id ?? null,
    contactId: message?.contact_id ?? null,
    campaignId: message?.campaign_id ?? null,
  };
  const now = nowIso();
  const stmts: D1PreparedStatement[] = [];
  const suppressed: string[] = [];

  if (type === "Bounce" && ev.bounce) {
    const permanent = ev.bounce.bounceType === "Permanent";
    for (const r of ev.bounce.bouncedRecipients ?? []) {
      const address = normalizeEmail(r.emailAddress);
      stmts.push(
        insertEventStmt(db, {
          ...ref,
          type: permanent ? "email.bounce.hard" : "email.bounce.soft",
          data: { address, bounceType: ev.bounce.bounceType, bounceSubType: ev.bounce.bounceSubType, diagnosticCode: r.diagnosticCode, feedbackId: ev.bounce.feedbackId },
          occurredAt: ev.bounce.timestamp,
        }),
      );
      if (permanent) {
        suppressed.push(address);
        stmts.push(
          addSuppressionStmt(db, {
            channel: "email",
            address,
            reason: "hard_bounce",
            source: "ses_sns",
            details: { providerMessageId, bounceSubType: ev.bounce.bounceSubType, diagnosticCode: r.diagnosticCode },
          }),
          db.prepare(`UPDATE contacts SET status = 'bounced', updated_at = ? WHERE email = ? AND status != 'complained'`).bind(now, address),
        );
      }
    }
    if (permanent && message) {
      stmts.push(db.prepare(`UPDATE messages SET status = 'bounced', updated_at = ? WHERE id = ?`).bind(now, message.id));
    }
  } else if (type === "Complaint" && ev.complaint) {
    for (const r of ev.complaint.complainedRecipients ?? []) {
      const address = normalizeEmail(r.emailAddress);
      suppressed.push(address);
      stmts.push(
        insertEventStmt(db, {
          ...ref,
          type: "email.complaint",
          data: { address, feedbackType: ev.complaint.complaintFeedbackType, feedbackId: ev.complaint.feedbackId },
          occurredAt: ev.complaint.timestamp,
        }),
        addSuppressionStmt(db, {
          channel: "email",
          address,
          reason: "complaint",
          source: "ses_sns",
          details: { providerMessageId, feedbackType: ev.complaint.complaintFeedbackType },
        }),
        db.prepare(`UPDATE contacts SET status = 'complained', updated_at = ? WHERE email = ?`).bind(now, address),
      );
    }
    if (message) {
      stmts.push(db.prepare(`UPDATE messages SET status = 'complained', updated_at = ? WHERE id = ?`).bind(now, message.id));
    }
  } else if (type === "Delivery") {
    stmts.push(insertEventStmt(db, { ...ref, type: "email.delivered", data: {}, occurredAt: ev.delivery?.timestamp }));
    if (message) {
      stmts.push(
        db.prepare(`UPDATE messages SET status = 'delivered', updated_at = ? WHERE id = ? AND status = 'sent'`).bind(now, message.id),
      );
    }
  } else {
    // Send, Reject, Open, Click, DeliveryDelay … vorerst nur protokollieren
    stmts.push(insertEventStmt(db, { ...ref, type: `email.ses.${type.toLowerCase()}`, data: ev }));
  }

  if (stmts.length) await db.batch(stmts);
  return { type, suppressed };
}
