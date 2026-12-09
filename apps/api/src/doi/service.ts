import { isValidEmail, normalizeEmail } from "@pv/shared";
import type { Env } from "../env.js";
import { insertEventStmt } from "../lib/events.js";
import { newId } from "../lib/ids.js";
import { signId, verifySignedId } from "../lib/signed-id.js";
import type { MailProvider } from "../mail/mail-provider.js";
import { SendService } from "../mail/send-service.js";
import { findSuppression } from "../suppressions/repo.js";
import { consentText, consentTextVersion, doiMail } from "./texts.js";

/**
 * Double-Opt-in für den Newsletter.
 *
 * Anfrage (Formular): Kontakt anlegen bzw. finden → Status „pending“ (außer schon angemeldet) →
 * Einwilligung „requested“ mit Wortlaut, IP, Browser, Formular → Bestätigungs-Mail.
 * Bestätigung (Link + Klick auf „Bestätigen“): Status „subscribed“, Einwilligung „confirmed“,
 * eine frühere Abmeldung auf der Sperrliste wird aufgehoben (neue, nachgewiesene Einwilligung).
 *
 * Antworten verraten nie, ob eine Adresse bekannt/angemeldet/gesperrt ist.
 */

const CONTEXT = "doi:v1:";
export const DOI_VALID_MS = 7 * 24 * 60 * 60_000;
const RESEND_MIN_MS = 10 * 60_000;
const MAX_REQUESTS_PER_DAY = 5;
const MAX_NAME = 100;

export interface SubscribeInput {
  email: string;
  firstName?: string | null;
  lastName?: string | null;
  /** Formular/Quelle, z. B. „website“ oder „messe-2027“. */
  source?: string | null;
  pageUrl?: string | null;
}

export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
  origin: string | null;
  now: Date;
}

export type SubscribeOutcome =
  | { status: "mail_sent"; contactId: string; consentId: string }
  | { status: "already_subscribed"; contactId: string }
  | { status: "blocked"; reason: string }
  | { status: "rate_limited"; contactId: string }
  | { status: "mail_failed"; contactId: string; error: string };

export function doiConfirmUrl(env: Env, token: string): string {
  return `${env.PUBLIC_BASE_URL.replace(/\/+$/, "")}/f/confirm/${token}`;
}

const clean = (v: string | null | undefined, max: number) => {
  const s = (v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().replace(/\s+/g, " ");
  return s ? s.slice(0, max) : null;
};

export async function requestSubscription(env: Env, provider: MailProvider, input: SubscribeInput, meta: RequestMeta): Promise<SubscribeOutcome> {
  if (!isValidEmail(input.email)) throw new Error("invalid_email");
  const db = env.DB;
  const email = normalizeEmail(input.email);
  const firstName = clean(input.firstName, MAX_NAME);
  const lastName = clean(input.lastName, MAX_NAME);
  const source = clean(input.source, 60) ?? "website";
  const now = meta.now.toISOString();

  const suppression = await findSuppression(db, "email", email);
  if (suppression && (suppression.reason === "hard_bounce" || suppression.reason === "complaint")) {
    return { status: "blocked", reason: suppression.reason };
  }

  // Bei mehreren Kontakten mit derselben E-Mail (z. B. aus Photovate): bevorzugt den angemeldeten, sonst den ältesten.
  let contact = await db
    .prepare(
      `SELECT id, status, first_name, last_name FROM contacts WHERE email = ?
       ORDER BY (status = 'subscribed') DESC, created_at, id LIMIT 1`,
    )
    .bind(email)
    .first<{ id: string; status: string; first_name: string | null; last_name: string | null }>();

  if (contact?.status === "subscribed" && !suppression) return { status: "already_subscribed", contactId: contact.id };
  if (contact?.status === "complained") return { status: "blocked", reason: "complained" };

  if (contact) {
    const recent = await db
      .prepare(
        `SELECT COUNT(*) AS day, SUM(occurred_at >= ?) AS recent FROM consents
         WHERE contact_id = ? AND channel = 'email' AND purpose = 'newsletter' AND action = 'requested' AND occurred_at >= ?`,
      )
      .bind(new Date(meta.now.getTime() - RESEND_MIN_MS).toISOString(), contact.id, new Date(meta.now.getTime() - 86_400_000).toISOString())
      .first<{ day: number; recent: number | null }>();
    if ((recent?.recent ?? 0) > 0 || (recent?.day ?? 0) >= MAX_REQUESTS_PER_DAY) return { status: "rate_limited", contactId: contact.id };
  }

  const stmts: D1PreparedStatement[] = [];
  if (!contact) {
    contact = { id: newId(), status: "pending", first_name: firstName, last_name: lastName };
    stmts.push(
      db
        .prepare(
          `INSERT INTO contacts (id, email, first_name, last_name, status, source, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'pending', 'form', ?, ?)`,
        )
        .bind(contact.id, email, firstName, lastName, now, now),
    );
  } else {
    stmts.push(
      db
        .prepare(
          `UPDATE contacts SET
             status = CASE WHEN status IN ('none','unsubscribed','bounced') THEN 'pending' ELSE status END,
             first_name = COALESCE(first_name, ?), last_name = COALESCE(last_name, ?), updated_at = ?
           WHERE id = ?`,
        )
        .bind(firstName, lastName, now, contact.id),
    );
  }

  const consentId = newId();
  const details = {
    textVersion: await consentTextVersion(env),
    pageUrl: clean(input.pageUrl, 500),
    origin: meta.origin,
    privacyPolicyUrl: env.PRIVACY_POLICY_URL || null,
  };
  stmts.push(
    db
      .prepare(
        `INSERT INTO consents (id, contact_id, channel, purpose, action, method, source, consent_text, ip_address, user_agent, details, occurred_at)
         VALUES (?, ?, 'email', 'newsletter', 'requested', 'form', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(consentId, contact.id, source, consentText(env), meta.ip, clean(meta.userAgent, 500), JSON.stringify(details), now),
    insertEventStmt(db, { type: "contact.doi_requested", channel: "email", contactId: contact.id, data: { consentId, source }, occurredAt: now }),
  );
  await db.batch(stmts);

  const secret = env.UNSUBSCRIBE_SECRET;
  if (!secret) throw new Error("UNSUBSCRIBE_SECRET ist nicht gesetzt.");
  const url = doiConfirmUrl(env, await signId(secret, CONTEXT, consentId));
  const mail = doiMail(env, url, contact.first_name ?? firstName);
  const result = await new SendService(env, provider).sendEmail({
    to: email,
    kind: "transactional",
    contactId: contact.id,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    allowSuppressionReasons: ["unsubscribe"],
  });
  if (result.status === "sent") return { status: "mail_sent", contactId: contact.id, consentId };
  if (result.status === "suppressed") return { status: "blocked", reason: result.reason };
  return { status: "mail_failed", contactId: contact.id, error: result.status === "failed" ? result.error : result.status };
}

export type ConfirmCheck =
  | { status: "valid"; consentId: string; contactId: string; email: string | null }
  | { status: "already_confirmed" }
  | { status: "expired" }
  | { status: "invalid" };

/** Prüft einen Bestätigungslink, ohne etwas zu ändern (für die Seite mit dem Bestätigen-Knopf). */
export async function checkConfirmToken(env: Env, token: string, now: Date): Promise<ConfirmCheck> {
  const secret = env.UNSUBSCRIBE_SECRET;
  if (!secret) throw new Error("UNSUBSCRIBE_SECRET ist nicht gesetzt.");
  const consentId = await verifySignedId(secret, CONTEXT, token);
  if (!consentId) return { status: "invalid" };
  const row = await env.DB.prepare(
    `SELECT r.id, r.contact_id, r.occurred_at, c.email,
            (SELECT COUNT(*) FROM consents x WHERE x.contact_id = r.contact_id AND x.action = 'confirmed'
               AND x.method = 'doi_link' AND json_extract(x.details, '$.requestId') = r.id) AS confirmed
     FROM consents r JOIN contacts c ON c.id = r.contact_id
     WHERE r.id = ? AND r.action = 'requested' AND r.purpose = 'newsletter'`,
  )
    .bind(consentId)
    .first<{ id: string; contact_id: string; occurred_at: string; email: string | null; confirmed: number }>();
  if (!row) return { status: "invalid" };
  if (row.confirmed > 0) return { status: "already_confirmed" };
  if (now.getTime() - new Date(row.occurred_at).getTime() > DOI_VALID_MS) return { status: "expired" };
  return { status: "valid", consentId: row.id, contactId: row.contact_id, email: row.email };
}

/** Bestätigt die Anmeldung (POST nach Klick auf „Bestätigen“). */
export async function confirmSubscription(
  env: Env,
  token: string,
  meta: { ip: string | null; userAgent: string | null; now: Date },
): Promise<ConfirmCheck> {
  const check = await checkConfirmToken(env, token, meta.now);
  if (check.status !== "valid") return check;
  const db = env.DB;
  const now = meta.now.toISOString();
  const req = await db
    .prepare(`SELECT source, consent_text, details FROM consents WHERE id = ?`)
    .bind(check.consentId)
    .first<{ source: string | null; consent_text: string | null; details: string }>();
  const reqDetails = JSON.parse(req?.details ?? "{}") as Record<string, unknown>;

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(`UPDATE contacts SET status = 'subscribed', updated_at = ? WHERE id = ? AND status <> 'complained'`)
      .bind(now, check.contactId),
    db
      .prepare(
        `INSERT INTO consents (id, contact_id, channel, purpose, action, method, source, consent_text, ip_address, user_agent, details, occurred_at)
         VALUES (?, ?, 'email', 'newsletter', 'confirmed', 'doi_link', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        newId(),
        check.contactId,
        req?.source ?? null,
        req?.consent_text ?? null,
        meta.ip,
        clean(meta.userAgent, 500),
        JSON.stringify({ requestId: check.consentId, textVersion: reqDetails.textVersion ?? null, email: check.email }),
        now,
      ),
    insertEventStmt(db, {
      type: "contact.subscribed",
      channel: "email",
      contactId: check.contactId,
      data: { source: "form", consentId: check.consentId },
      occurredAt: now,
    }),
  ];
  // Neue, nachgewiesene Einwilligung hebt eine frühere Abmeldung auf (nicht aber Bounces/Beschwerden).
  if (check.email) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO events (id, type, channel, contact_id, data, occurred_at, created_at)
           SELECT ?, 'suppression.removed', 'email', ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM suppressions WHERE channel = 'email' AND address = ? AND reason = 'unsubscribe')`,
        )
        .bind(newId(), check.contactId, JSON.stringify({ reason: "unsubscribe", by: "doi_confirmation", consentId: check.consentId }), now, now, check.email),
      db.prepare(`DELETE FROM suppressions WHERE channel = 'email' AND address = ? AND reason = 'unsubscribe'`).bind(check.email),
    );
  }
  await db.batch(stmts);
  return check;
}
