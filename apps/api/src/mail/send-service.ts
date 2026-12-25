import { EXISTING_CUSTOMER_BASIS, isValidEmail, normalizeEmail, OBJECTION_NOTICE, SURVEY_PLACEHOLDER, type MessageKind } from "@pv/shared";
import type { Env } from "../env.js";
import { insertEventStmt } from "../lib/events.js";
import { newId } from "../lib/ids.js";
import { nowIso } from "../lib/time.js";
import { findSuppression } from "../suppressions/repo.js";
import { createUnsubscribeToken, listUnsubscribeHeaders, unsubscribeUrl } from "../unsubscribe/token.js";
import { createSurveyToken } from "../survey/token.js";
import { MailProviderError, type MailProvider } from "./mail-provider.js";

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text: string;
  kind: MessageKind;
  contactId?: string | null;
  campaignId?: string | null;
  automationRunId?: string | null;
  /**
   * Nur für Double-Opt-in-Mails: Sperrgründe, die diesen Versand nicht verhindern.
   * Wer sich selbst neu anmeldet, darf die Bestätigungs-Mail erhalten, auch nach früherer Abmeldung.
   * Hardbounces und Beschwerden sperren immer.
   */
  allowSuppressionReasons?: readonly ("unsubscribe" | "manual")[];
  /** Bereits angelegte Nachricht (Newsletter-Versand über die Queue): wird verwendet statt eine neue anzulegen. */
  existingMessageId?: string;
  /**
   * Newsletter/Automations-Mail „auch an Bestandskunden“ (§ 7 Abs. 3 UWG): Kontakte mit marketing_basis existing_customer
   * und Status none/pending dürfen die Mail bekommen – dann immer mit Widerspruchshinweis.
   */
  allowExistingCustomer?: boolean;
  /** Widerspruchshinweis unabhängig vom Empfänger einfügen (Testmail eines solchen Newsletters). */
  objectionNotice?: boolean;
}

/** Setzt den Widerspruchshinweis vor den Abmeldelink (HTML: vor das <a>, Text: vor die Zeile). */
export function withObjectionNotice(html: string, text: string): { html: string; text: string } {
  const esc = OBJECTION_NOTICE.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const anchor = new RegExp(`<a\\b[^>]*href=["']${UNSUBSCRIBE_PLACEHOLDER.replace(/[{}]/g, "\\$&")}["']`, "i");
  const m = anchor.exec(html);
  const htmlOut = m
    ? `${html.slice(0, m.index)}<span class="pv-objection">${esc}</span><br>${html.slice(m.index)}`
    : html.replace(/<\/body>/i, `<p style="font-size:12px;color:#666;text-align:center">${esc}</p></body>`);
  const lines = text.split("\n");
  const i = lines.findIndex((l) => l.includes(UNSUBSCRIBE_PLACEHOLDER));
  if (i >= 0) lines.splice(i, 0, OBJECTION_NOTICE, "");
  else lines.push("", OBJECTION_NOTICE);
  return { html: htmlOut, text: lines.join("\n") };
}

export type SendEmailOutcome =
  | { status: "sent"; messageId: string; providerMessageId: string }
  | { status: "suppressed"; messageId: string; reason: string }
  | { status: "not_subscribed"; messageId: string; contactStatus: string }
  | { status: "failed"; messageId: string; error: string; retryable: boolean };

/** Nachrichtenarten, die eine Newsletter-Einwilligung (Status subscribed) voraussetzen. */
const MARKETING_KINDS: ReadonlySet<MessageKind> = new Set(["campaign", "automation"]);

/** Platzhalter im HTML/Text, der durch den Abmeldelink ersetzt wird. */
export const UNSUBSCRIBE_PLACEHOLDER = "{{unsubscribe_url}}";

export class SendService {
  constructor(
    private readonly env: Env,
    private readonly provider: MailProvider,
  ) {}

  /**
   * Zentraler Versandweg für E-Mails. Reihenfolge:
   * 1. Adresse prüfen/normalisieren
   * 2. Nachricht protokollieren (messages)
   * 3. Sperrliste prüfen – IMMER, auch für Testmails
   * 4. Bei Marketing-Mails: Kontakt muss "subscribed" sein
   * 5. Abmeldelink + List-Unsubscribe-Header (RFC 8058) erzeugen
   * 6. Versand über MailProvider, Ergebnis protokollieren
   */
  async sendEmail(input: SendEmailInput): Promise<SendEmailOutcome> {
    if (!isValidEmail(input.to)) throw new Error("Ungültige E-Mail-Adresse");
    const address = normalizeEmail(input.to);
    const db = this.env.DB;
    const messageId = input.existingMessageId ?? newId();
    const now = nowIso();

    if (input.existingMessageId) {
      await db
        .prepare(`UPDATE messages SET address = ?, subject = ?, provider = ?, updated_at = ? WHERE id = ?`)
        .bind(address, input.subject, this.provider.name, now, messageId)
        .run();
    } else {
      await db
        .prepare(
          `INSERT INTO messages (id, channel, kind, contact_id, campaign_id, automation_run_id, address, subject, status, provider, created_at, updated_at)
           VALUES (?, 'email', ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`,
        )
        .bind(
          messageId,
          input.kind,
          input.contactId ?? null,
          input.campaignId ?? null,
          input.automationRunId ?? null,
          address,
          input.subject,
          this.provider.name,
          now,
          now,
        )
        .run();
    }

    const suppression = await findSuppression(db, "email", address);
    const allowed = (input.allowSuppressionReasons ?? []) as readonly string[];
    if (suppression && !(input.kind === "transactional" && allowed.includes(suppression.reason))) {
      await this.markMessage(messageId, "suppressed", `suppressed:${suppression.reason}`);
      return { status: "suppressed", messageId, reason: suppression.reason };
    }

    let notice = input.objectionNotice === true;
    if (MARKETING_KINDS.has(input.kind)) {
      const contact = input.contactId
        ? await db
            .prepare(`SELECT status, marketing_basis FROM contacts WHERE id = ?`)
            .bind(input.contactId)
            .first<{ status: string; marketing_basis: string | null }>()
        : null;
      const contactStatus = contact?.status ?? "missing";
      const asCustomer =
        contactStatus !== "subscribed" &&
        (input.kind === "campaign" || input.kind === "automation") &&
        input.allowExistingCustomer === true &&
        contact?.marketing_basis === EXISTING_CUSTOMER_BASIS &&
        (contactStatus === "none" || contactStatus === "pending");
      if (asCustomer) notice = true;
      else if (contactStatus !== "subscribed") {
        await this.markMessage(messageId, "suppressed", `not_subscribed:${contactStatus}`);
        return { status: "not_subscribed", messageId, contactStatus };
      }
    }

    const secret = this.env.UNSUBSCRIBE_SECRET;
    if (!secret) throw new Error("UNSUBSCRIBE_SECRET ist nicht gesetzt.");
    if (!/^https:\/\//.test(this.env.PUBLIC_BASE_URL ?? "")) {
      throw new Error("PUBLIC_BASE_URL ist nicht gesetzt (https://…); ohne sie gäbe es keinen gültigen Abmeldelink.");
    }
    const unsubUrl = unsubscribeUrl(this.env.PUBLIC_BASE_URL, await createUnsubscribeToken(secret, messageId));
    const body = notice ? withObjectionNotice(input.html, input.text) : { html: input.html, text: input.text };
    body.html = stripGoogleFonts(body.html);
    // Persönlicher Umfrage-Link (Baustein „Zufriedenheit“), nur wenn die Mail ihn enthält.
    if (body.html.includes(SURVEY_PLACEHOLDER) || body.text.includes(SURVEY_PLACEHOLDER)) {
      const surveyUrl = `${this.env.PUBLIC_BASE_URL.replace(/\/+$/, "")}/f/umfrage/${await createSurveyToken(secret, messageId)}`;
      body.html = body.html.replaceAll(SURVEY_PLACEHOLDER, surveyUrl);
      body.text = body.text.replaceAll(SURVEY_PLACEHOLDER, surveyUrl);
    }

    try {
      const result = await this.provider.send({
        from: { address: this.env.MAIL_FROM_ADDRESS, name: this.env.MAIL_FROM_NAME || undefined },
        to: address,
        replyTo: this.env.MAIL_REPLY_TO || undefined,
        subject: input.subject,
        html: body.html.replaceAll(UNSUBSCRIBE_PLACEHOLDER, unsubUrl),
        text: body.text.replaceAll(UNSUBSCRIBE_PLACEHOLDER, unsubUrl),
        headers: listUnsubscribeHeaders(unsubUrl),
        tags: { message_id: messageId, kind: input.kind, ...(input.campaignId ? { campaign_id: input.campaignId } : {}) },
      });
      const sentAt = nowIso();
      await db.batch([
        db
          .prepare(`UPDATE messages SET status = 'sent', provider_message_id = ?, sent_at = ?, updated_at = ? WHERE id = ?`)
          .bind(result.providerMessageId, sentAt, sentAt, messageId),
        insertEventStmt(db, {
          type: "email.sent",
          channel: "email",
          contactId: input.contactId,
          messageId,
          campaignId: input.campaignId,
          data: { provider: this.provider.name, providerMessageId: result.providerMessageId },
        }),
      ]);
      return { status: "sent", messageId, providerMessageId: result.providerMessageId };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      const retryable = err instanceof MailProviderError ? err.retryable : false;
      await this.markMessage(messageId, "failed", error);
      return { status: "failed", messageId, error, retryable };
    }
  }

  private async markMessage(id: string, status: string, error: string | null): Promise<void> {
    await this.env.DB.prepare(`UPDATE messages SET status = ?, error = ?, updated_at = ? WHERE id = ?`)
      .bind(status, error, nowIso(), id)
      .run();
  }
}

/**
 * MJML bettet für Lato/Open Sans/Roboto … standardmäßig Google-Fonts-Links ein. Beim Öffnen würde das Mailprogramm
 * dann Google kontaktieren – wir liefern Schriften selbst aus. Entfernt <link …fonts.googleapis.com…> und @import davon
 * (auch in schon gespeicherten Mails).
 */
export function stripGoogleFonts(html: string): string {
  if (!html.includes("fonts.googleapis.com")) return html;
  return html
    .replace(/<link\b[^>]*fonts\.googleapis\.com[^>]*>/gi, "")
    .replace(/@import\s+url\(\s*['"]?https?:\/\/fonts\.googleapis\.com[^)]*\)\s*;?/gi, "");
}
