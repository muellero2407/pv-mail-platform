import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { MailProviderError } from "../src/mail/mail-provider.js";
import { SendService } from "../src/mail/send-service.js";
import { addSuppression } from "../src/suppressions/repo.js";
import { verifyUnsubscribeToken } from "../src/unsubscribe/token.js";
import { countRows, insertContact, RecordingMailProvider } from "./helpers.js";

const base = { subject: "Hallo", html: "<a href=\"{{unsubscribe_url}}\">Abmelden</a>", text: "Abmelden: {{unsubscribe_url}}" };

describe("SendService", () => {
  it("versendet eine Testmail mit List-Unsubscribe-Headern (RFC 8058) und protokolliert sie", async () => {
    const provider = new RecordingMailProvider();
    const out = await new SendService(env, provider).sendEmail({ ...base, to: " Max@Example.TEST ", kind: "test" });

    expect(out.status).toBe("sent");
    expect(provider.sent).toHaveLength(1);
    const mail = provider.sent[0]!;
    expect(mail.to).toBe("max@example.test");
    expect(mail.from).toEqual({ address: "newsletter@news.example.test", name: "Sonnen Test GmbH" });

    const lu = mail.headers?.["List-Unsubscribe"];
    expect(lu).toMatch(/^<https:\/\/go\.example\.test\/u\/[0-9A-Z]{26}\.[\w-]{43}>$/);
    expect(mail.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    const url = lu!.slice(1, -1);
    expect(mail.html).toContain(url);
    expect(mail.text).toContain(url);
    expect(mail.html).not.toContain("{{unsubscribe_url}}");

    // Token zeigt auf die protokollierte Nachricht
    const token = url.split("/u/")[1]!;
    expect(await verifyUnsubscribeToken(env.UNSUBSCRIBE_SECRET!, token)).toBe(out.messageId);

    const row = await env.DB.prepare("SELECT status, provider_message_id, address FROM messages WHERE id = ?")
      .bind(out.messageId)
      .first<{ status: string; provider_message_id: string; address: string }>();
    expect(row).toEqual({ status: "sent", provider_message_id: expect.stringMatching(/^ses-msg-1-/), address: "max@example.test" });
    expect(await countRows("events", "type = 'email.sent' AND message_id = ?", out.messageId)).toBe(1);
  });

  it("versendet nicht an Adressen auf der Sperrliste – auch keine Testmail", async () => {
    await addSuppression(env.DB, { channel: "email", address: "blocked@example.test", reason: "hard_bounce", source: "test" });
    const provider = new RecordingMailProvider();
    const out = await new SendService(env, provider).sendEmail({ ...base, to: "BLOCKED@example.test", kind: "test" });

    expect(out).toMatchObject({ status: "suppressed", reason: "hard_bounce" });
    expect(provider.sent).toHaveLength(0);
    const row = await env.DB.prepare("SELECT status FROM messages WHERE id = ?").bind(out.messageId).first<{ status: string }>();
    expect(row?.status).toBe("suppressed");
  });

  it("versendet Marketing-Mails nur an Kontakte mit Status subscribed", async () => {
    await insertContact("01JTESTPENDING00000000000A", "pending@example.test", "pending");
    await insertContact("01JTESTSUBSCRIBED000000000", "sub@example.test", "subscribed");
    const provider = new RecordingMailProvider();
    const svc = new SendService(env, provider);

    const pending = await svc.sendEmail({ ...base, to: "pending@example.test", kind: "campaign", contactId: "01JTESTPENDING00000000000A" });
    expect(pending).toMatchObject({ status: "not_subscribed", contactStatus: "pending" });

    // Status „none“ (z. B. Photovate-Kontakt ohne Einwilligung) erhält ebenfalls keinen Newsletter.
    await insertContact("01JTESTNONE000000000000000", "none@example.test", "none");
    const none = await svc.sendEmail({ ...base, to: "none@example.test", kind: "campaign", contactId: "01JTESTNONE000000000000000" });
    expect(none).toMatchObject({ status: "not_subscribed", contactStatus: "none" });

    const noContact = await svc.sendEmail({ ...base, to: "lead@example.test", kind: "automation" });
    expect(noContact).toMatchObject({ status: "not_subscribed", contactStatus: "missing" });

    const ok = await svc.sendEmail({ ...base, to: "sub@example.test", kind: "campaign", contactId: "01JTESTSUBSCRIBED000000000" });
    expect(ok.status).toBe("sent");
    expect(provider.sent.map((m) => m.to)).toEqual(["sub@example.test"]);
  });

  it("protokolliert Fehler des Anbieters und meldet, ob ein Retry sinnvoll ist", async () => {
    const provider = new RecordingMailProvider(new MailProviderError("SES 429: Throttling", 429, true));
    const out = await new SendService(env, provider).sendEmail({ ...base, to: "x@example.test", kind: "test" });
    expect(out).toMatchObject({ status: "failed", retryable: true });
    const row = await env.DB.prepare("SELECT status, error FROM messages WHERE id = ?").bind(out.messageId).first<{ status: string; error: string }>();
    expect(row?.status).toBe("failed");
    expect(row?.error).toContain("Throttling");
  });
});

describe("SendService – Konfiguration", () => {
  it("verweigert den Versand ohne PUBLIC_BASE_URL, weil sonst kein gültiger Abmeldelink entsteht", async () => {
    const provider = new RecordingMailProvider();
    const svc = new SendService({ ...env, PUBLIC_BASE_URL: "" }, provider);
    await expect(svc.sendEmail({ ...base, to: "cfg@example.test", kind: "test" })).rejects.toThrow(/PUBLIC_BASE_URL/);
    expect(provider.sent).toHaveLength(0);
  });
});
