import { AwsClient } from "aws4fetch";
import { MailProviderError, type MailProvider, type OutgoingEmail, type SendResult } from "./mail-provider.js";

export interface SesConfig {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  configurationSet?: string;
  /** Für Tests austauschbar. */
  fetch?: (request: Request) => Promise<Response>;
}

/**
 * Amazon SES v2 (SendEmail, "Simple"-Inhalt mit eigenen Headern).
 * https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_SendEmail.html
 */
export class SesMailProvider implements MailProvider {
  readonly name = "ses";
  private readonly client: AwsClient;
  private readonly endpoint: string;
  private readonly doFetch: (request: Request) => Promise<Response>;

  constructor(private readonly config: SesConfig) {
    // DSGVO-Leitplanke: nur EU-Regionen zulassen.
    if (!/^eu-[a-z]+-\d$/.test(config.region)) {
      throw new Error(`SES-Region ${config.region} ist nicht erlaubt (nur EU-Regionen).`);
    }
    this.client = new AwsClient({
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      service: "ses",
      region: config.region,
    });
    this.endpoint = `https://email.${config.region}.amazonaws.com/v2/email/outbound-emails`;
    this.doFetch = config.fetch ?? ((r) => fetch(r));
  }

  async send(email: OutgoingEmail): Promise<SendResult> {
    const body = {
      FromEmailAddress: formatAddress(email.from.address, email.from.name),
      Destination: { ToAddresses: [email.to] },
      ReplyToAddresses: email.replyTo ? [email.replyTo] : undefined,
      Content: {
        Simple: {
          Subject: { Data: email.subject, Charset: "UTF-8" },
          Body: {
            Html: { Data: email.html, Charset: "UTF-8" },
            Text: { Data: email.text, Charset: "UTF-8" },
          },
          Headers: email.headers
            ? Object.entries(email.headers).map(([Name, Value]) => ({ Name, Value }))
            : undefined,
        },
      },
      ConfigurationSetName: this.config.configurationSet || undefined,
      EmailTags: email.tags
        ? Object.entries(email.tags).map(([Name, Value]) => ({ Name, Value: sanitizeTag(Value) }))
        : undefined,
    };

    const signed = await this.client.sign(this.endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

    const res = await this.doFetch(signed);
    const text = await res.text();
    if (!res.ok) {
      // 429/5xx sind wiederholbar, 4xx (z. B. MessageRejected, Sandbox) nicht.
      const retryable = res.status === 429 || res.status >= 500;
      throw new MailProviderError(`SES ${res.status}: ${truncate(text, 500)}`, res.status, retryable);
    }
    const json = JSON.parse(text) as { MessageId?: string };
    if (!json.MessageId) throw new MailProviderError("SES-Antwort ohne MessageId", res.status);
    return { providerMessageId: json.MessageId };
  }
}

/** "Name" <adresse>, Nicht-ASCII-Namen als MIME encoded-word (RFC 2047). */
export function formatAddress(address: string, name?: string): string {
  if (!name) return address;
  if (/^[\x20-\x7e]*$/.test(name)) {
    return `"${name.replace(/(["\\])/g, "\\$1")}" <${address}>`;
  }
  const bytes = new TextEncoder().encode(name);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return `=?UTF-8?B?${btoa(bin)}?= <${address}>`;
}

/** SES-Tags erlauben nur [A-Za-z0-9_-], max. 256 Zeichen. */
function sanitizeTag(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 256);
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}
