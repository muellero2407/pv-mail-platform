import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { SendService } from "../src/mail/send-service.js";
import { createUnsubscribeToken, verifyUnsubscribeToken } from "../src/unsubscribe/token.js";
import { countRows, insertContact, RecordingMailProvider } from "./helpers.js";

const app = createApp();
const secret = "test-unsubscribe-secret-0123456789abcdef";

async function sendTo(contactId: string, email: string): Promise<{ messageId: string; path: string }> {
  const provider = new RecordingMailProvider();
  const out = await new SendService(env, provider).sendEmail({
    to: email,
    contactId,
    kind: "campaign",
    subject: "News",
    html: "<p>x</p>",
    text: "x",
  });
  expect(out.status).toBe("sent");
  const url = provider.sent[0]!.headers!["List-Unsubscribe"]!.slice(1, -1);
  return { messageId: out.messageId, path: new URL(url).pathname };
}

describe("Abmelde-Token", () => {
  it("ist gültig für die eigene Nachricht und ungültig bei Manipulation", async () => {
    const id = "01JABCDEFGHJKMNPQRSTVWXYZ0";
    const token = await createUnsubscribeToken(secret, id);
    expect(await verifyUnsubscribeToken(secret, token)).toBe(id);
    expect(await verifyUnsubscribeToken(secret, token.replace(id, "01JABCDEFGHJKMNPQRSTVWXYZ1"))).toBeNull();
    expect(await verifyUnsubscribeToken("another-secret-0123456789abcdef-xyz", token)).toBeNull();
    expect(await verifyUnsubscribeToken(secret, "kaputt")).toBeNull();
  });

  it("verlangt ein ausreichend langes Geheimnis", async () => {
    await expect(createUnsubscribeToken("kurz", "01JABCDEFGHJKMNPQRSTVWXYZ0")).rejects.toThrow(/32 Zeichen/);
  });
});

describe("Abmeldung über /u/:token", () => {
  it("GET zeigt nur die Bestätigungsseite und meldet nicht ab (Link-Scanner)", async () => {
    await insertContact("01JCONTACTGET0000000000000", "get@example.test", "subscribed");
    const { path } = await sendTo("01JCONTACTGET0000000000000", "get@example.test");

    const res = await app.request(path, {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toContain("Jetzt abmelden");
    expect(await countRows("suppressions", "address = ?", "get@example.test")).toBe(0);
  });

  it("One-Click-POST (RFC 8058) meldet ab, sperrt die Adresse und protokolliert den Widerruf", async () => {
    await insertContact("01JCONTACTONECLICK00000000", "oneclick@example.test", "subscribed");
    const { path, messageId } = await sendTo("01JCONTACTONECLICK00000000", "oneclick@example.test");

    const res = await app.request(
      path,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "List-Unsubscribe=One-Click",
      },
      env,
    );
    expect(res.status).toBe(200);

    const sup = await env.DB.prepare("SELECT reason, source FROM suppressions WHERE channel='email' AND address=?")
      .bind("oneclick@example.test")
      .first();
    expect(sup).toEqual({ reason: "unsubscribe", source: "one_click" });
    const contact = await env.DB.prepare("SELECT status FROM contacts WHERE id=?").bind("01JCONTACTONECLICK00000000").first<{ status: string }>();
    expect(contact?.status).toBe("unsubscribed");
    expect(await countRows("consents", "contact_id=? AND action='revoked'", "01JCONTACTONECLICK00000000")).toBe(1);
    expect(await countRows("events", "type='email.unsubscribed' AND message_id=?", messageId)).toBe(1);

    // Wiederholung ist idempotent
    const again = await app.request(path, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" }, env);
    expect(again.status).toBe(200);
    expect(await countRows("consents", "contact_id=? AND action='revoked'", "01JCONTACTONECLICK00000000")).toBe(1);

    // Danach wird nicht mehr versendet
    const provider = new RecordingMailProvider();
    const out = await new SendService(env, provider).sendEmail({ to: "oneclick@example.test", kind: "test", subject: "x", html: "x", text: "x" });
    expect(out.status).toBe("suppressed");
    expect(provider.sent).toHaveLength(0);
  });

  it("Formular der Abmeldeseite meldet ab und zeigt eine Bestätigung", async () => {
    await insertContact("01JCONTACTFORM000000000000", "form@example.test", "subscribed");
    const { path } = await sendTo("01JCONTACTFORM000000000000", "form@example.test");
    const res = await app.request(path, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "confirm=1" }, env);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Abmeldung erfolgreich");
    expect(await countRows("suppressions", "address=? AND source='unsubscribe_page'", "form@example.test")).toBe(1);
  });

  it("überschreibt den Status bounced nicht", async () => {
    await insertContact("01JCONTACTBOUNCED000000000", "b@example.test", "subscribed");
    const { path } = await sendTo("01JCONTACTBOUNCED000000000", "b@example.test");
    await env.DB.prepare("UPDATE contacts SET status='bounced' WHERE id=?").bind("01JCONTACTBOUNCED000000000").run();
    await app.request(path, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" }, env);
    const contact = await env.DB.prepare("SELECT status FROM contacts WHERE id=?").bind("01JCONTACTBOUNCED000000000").first<{ status: string }>();
    expect(contact?.status).toBe("bounced");
  });

  it("lehnt ungültige Tokens ab", async () => {
    const res = await app.request("/u/01JABCDEFGHJKMNPQRSTVWXYZ0.AAAA", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" }, env);
    expect(res.status).toBe(400);
    expect((await app.request("/u/quatsch", {}, env)).status).toBe(400);
  });
});
