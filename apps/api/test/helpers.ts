import { env } from "cloudflare:test";
import type { MailProvider, OutgoingEmail, SendResult } from "../src/mail/mail-provider.js";

export class RecordingMailProvider implements MailProvider {
  readonly name = "ses";
  readonly sent: OutgoingEmail[] = [];
  private counter = 0;
  constructor(private readonly fail?: Error) {}
  async send(email: OutgoingEmail): Promise<SendResult> {
    if (this.fail) throw this.fail;
    this.sent.push(email);
    return { providerMessageId: `ses-msg-${++this.counter}-${crypto.randomUUID()}` };
  }
}

export async function insertContact(
  id: string,
  email: string,
  status: "none" | "pending" | "subscribed" | "unsubscribed" | "bounced" | "complained",
): Promise<void> {
  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO contacts (id, email, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(id, email, status, now, now)
    .run();
}

export async function countRows(table: string, where = "1=1", ...binds: unknown[]): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).bind(...binds).first<{ n: number }>();
  return row?.n ?? 0;
}
