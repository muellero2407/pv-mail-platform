import { env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { SendService } from "../src/mail/send-service.js";
import { clearSnsCertCache, isAllowedSnsUrl } from "../src/sns/verify.js";
import { countRows, insertContact, RecordingMailProvider } from "./helpers.js";
import { CERT_URL, createTestSigner, notification, sesBounce, sesComplaint, type TestSigner } from "./sns-helpers.js";

let signer: TestSigner;
let certFetches: string[];
let confirmed: string[];
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  signer = await createTestSigner();
});

beforeEach(() => {
  clearSnsCertCache();
  certFetches = [];
  confirmed = [];
  app = createApp({
    fetchSnsCert: async (url) => {
      certFetches.push(url);
      return signer.certPem;
    },
    confirmSnsSubscription: async (url) => {
      confirmed.push(url);
    },
  });
});

const post = (body: unknown) =>
  app.request("/webhooks/ses", { method: "POST", headers: { "content-type": "text/plain; charset=UTF-8" }, body: JSON.stringify(body) }, env);

describe("SNS-Webhook für SES-Ereignisse", () => {
  it("Hardbounce (Mailbox-Simulator) landet sofort in der Sperrliste und blockiert weiteren Versand", async () => {
    const address = "bounce@simulator.amazonses.com";
    await insertContact("01JCONTACTSIMULATOR0000000", address, "subscribed");
    const provider = new RecordingMailProvider();
    const sent = await new SendService(env, provider).sendEmail({ to: address, kind: "test", subject: "x", html: "x", text: "x" });
    expect(sent.status).toBe("sent");
    const providerId = sent.status === "sent" ? sent.providerMessageId : "";

    const res = await post(await signer.sign(notification(sesBounce(address, providerId))));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ type: "Bounce", suppressed: [address] });
    expect(certFetches).toEqual([CERT_URL]);

    const sup = await env.DB.prepare("SELECT reason, source FROM suppressions WHERE channel='email' AND address=?").bind(address).first();
    expect(sup).toEqual({ reason: "hard_bounce", source: "ses_sns" });
    const msg = await env.DB.prepare("SELECT status FROM messages WHERE id=?").bind(sent.messageId).first<{ status: string }>();
    expect(msg?.status).toBe("bounced");
    const contact = await env.DB.prepare("SELECT status FROM contacts WHERE id=?").bind("01JCONTACTSIMULATOR0000000").first<{ status: string }>();
    expect(contact?.status).toBe("bounced");
    expect(await countRows("events", "type='email.bounce.hard' AND message_id=?", sent.messageId)).toBe(1);

    const again = await new SendService(env, provider).sendEmail({ to: address, kind: "test", subject: "x", html: "x", text: "x" });
    expect(again).toMatchObject({ status: "suppressed", reason: "hard_bounce" });
    expect(provider.sent).toHaveLength(1);
  });

  it("Beschwerde landet in der Sperrliste und ersetzt eine frühere Abmeldung als Grund", async () => {
    const address = "complaint@simulator.amazonses.com";
    await env.DB.prepare(
      "INSERT INTO suppressions (id, channel, address, reason, source, created_at) VALUES ('01JSUPPRESSIONOLD000000000','email',?,'unsubscribe','one_click',?)",
    )
      .bind(address, new Date().toISOString())
      .run();
    const res = await post(await signer.sign(notification(sesComplaint(address, "unknown-msg"))));
    expect(res.status).toBe(200);
    const sup = await env.DB.prepare("SELECT reason FROM suppressions WHERE address=?").bind(address).first<{ reason: string }>();
    expect(sup?.reason).toBe("complaint");
  });

  it("Softbounce wird nur protokolliert, nicht gesperrt", async () => {
    const res = await post(await signer.sign(notification(sesBounce("full@example.test", "m-soft", "Transient"))));
    expect(res.status).toBe(200);
    expect(await countRows("suppressions", "address=?", "full@example.test")).toBe(0);
    expect(await countRows("events", "type='email.bounce.soft' AND data LIKE ?", "%full@example.test%")).toBe(1);
  });

  it("lehnt manipulierte Nachrichten ab", async () => {
    const signed = await signer.sign(notification(sesBounce("victim@example.test", "m1")));
    const tampered = { ...signed, Message: JSON.stringify(sesBounce("other@example.test", "m1")) };
    const res = await post(tampered);
    expect(res.status).toBe(403);
    expect(await countRows("suppressions", "address IN (?, ?)", "victim@example.test", "other@example.test")).toBe(0);
  });

  it("lehnt fremde Topics und fremde Zertifikats-Hosts ab, ohne das Zertifikat zu laden", async () => {
    const wrongTopic = await signer.sign(notification(sesBounce("a@example.test", "m"), { TopicArn: "arn:aws:sns:eu-central-1:999999999999:evil" }));
    expect((await post(wrongTopic)).status).toBe(403);

    const wrongHost = await signer.sign(notification(sesBounce("a@example.test", "m"), { SigningCertURL: "https://evil.example.com/cert.pem" }));
    expect((await post(wrongHost)).status).toBe(403);
    expect(certFetches).toEqual([]);
  });

  it("bestätigt Abos nur für erlaubte Topics über eine SNS-URL", async () => {
    const msg = await signer.sign({
      Type: "SubscriptionConfirmation",
      MessageId: "sub-1",
      TopicArn: "arn:aws:sns:eu-central-1:123456789012:ses-events",
      Message: "You have chosen to subscribe…",
      Timestamp: new Date().toISOString(),
      SignatureVersion: "2",
      SigningCertURL: CERT_URL,
      Token: "tok",
      SubscribeURL: "https://sns.eu-central-1.amazonaws.com/?Action=ConfirmSubscription&Token=tok",
    });
    const res = await post(msg);
    expect(res.status).toBe(200);
    expect(confirmed).toEqual(["https://sns.eu-central-1.amazonaws.com/?Action=ConfirmSubscription&Token=tok"]);
  });

  it("prüft SNS-URLs streng", () => {
    expect(isAllowedSnsUrl("https://sns.eu-central-1.amazonaws.com/x.pem", ["eu-central-1"])).toBe(true);
    expect(isAllowedSnsUrl("http://sns.eu-central-1.amazonaws.com/x.pem", ["eu-central-1"])).toBe(false);
    expect(isAllowedSnsUrl("https://sns.eu-central-1.amazonaws.com.evil.com/x.pem", ["eu-central-1"])).toBe(false);
    expect(isAllowedSnsUrl("https://sns.us-east-1.amazonaws.com/x.pem", ["eu-central-1"])).toBe(false);
  });
});
