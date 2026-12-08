/** Ausgehende E-Mail, unabhängig vom Anbieter. */
export interface OutgoingEmail {
  from: { address: string; name?: string };
  to: string;
  replyTo?: string;
  subject: string;
  html: string;
  text: string;
  /** Zusätzliche Header, z. B. List-Unsubscribe. */
  headers?: Record<string, string>;
  /** Anbieter-Tags (bei SES als EmailTags für Event-Zuordnung). */
  tags?: Record<string, string>;
}

export interface SendResult {
  providerMessageId: string;
}

export interface MailProvider {
  readonly name: string;
  send(email: OutgoingEmail): Promise<SendResult>;
}

export class MailProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly retryable = false,
  ) {
    super(message);
    this.name = "MailProviderError";
  }
}
