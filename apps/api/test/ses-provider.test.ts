import { describe, expect, it } from "vitest";
import { formatAddress, SesMailProvider } from "../src/mail/ses-provider.js";

const email = {
  from: { address: "newsletter@news.example.test", name: "Sonnen Test GmbH" },
  to: "max@example.test",
  subject: "Betreff mit Ümlaut",
  html: "<p>Hallo</p>",
  text: "Hallo",
  headers: { "List-Unsubscribe": "<https://go.example.test/u/abc>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  tags: { message_id: "01ABC", campaign_id: "kampagne 1" },
};

describe("SesMailProvider", () => {
  it("sendet einen signierten SES-v2-Request nach eu-central-1 mit eigenen Headern", async () => {
    let captured: Request | undefined;
    const provider = new SesMailProvider({
      accessKeyId: "AKIDTEST",
      secretAccessKey: "secret",
      region: "eu-central-1",
      configurationSet: "pv-mail-default",
      fetch: async (req) => {
        captured = req;
        return new Response(JSON.stringify({ MessageId: "0100018c-abc" }), { status: 200 });
      },
    });

    const res = await provider.send(email);
    expect(res.providerMessageId).toBe("0100018c-abc");
    expect(captured!.url).toBe("https://email.eu-central-1.amazonaws.com/v2/email/outbound-emails");
    expect(captured!.method).toBe("POST");
    expect(captured!.headers.get("authorization")).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDTEST\/\d{8}\/eu-central-1\/ses\/aws4_request/,
    );

    const body = (await captured!.json()) as any;
    expect(body.FromEmailAddress).toBe('"Sonnen Test GmbH" <newsletter@news.example.test>');
    expect(body.Destination.ToAddresses).toEqual(["max@example.test"]);
    expect(body.ConfigurationSetName).toBe("pv-mail-default");
    expect(body.Content.Simple.Subject).toEqual({ Data: "Betreff mit Ümlaut", Charset: "UTF-8" });
    expect(body.Content.Simple.Headers).toEqual([
      { Name: "List-Unsubscribe", Value: "<https://go.example.test/u/abc>" },
      { Name: "List-Unsubscribe-Post", Value: "List-Unsubscribe=One-Click" },
    ]);
    expect(body.EmailTags).toContainEqual({ Name: "campaign_id", Value: "kampagne_1" });
  });

  it("verweigert Regionen außerhalb der EU", () => {
    expect(() => new SesMailProvider({ accessKeyId: "a", secretAccessKey: "b", region: "us-east-1" })).toThrow(/nur EU/);
  });

  it("wirft bei Fehlern einen MailProviderError mit Retry-Hinweis", async () => {
    const mk = (status: number) =>
      new SesMailProvider({
        accessKeyId: "a",
        secretAccessKey: "b",
        region: "eu-central-1",
        fetch: async () => new Response('{"message":"x"}', { status }),
      });
    await expect(mk(400).send(email)).rejects.toMatchObject({ status: 400, retryable: false });
    await expect(mk(429).send(email)).rejects.toMatchObject({ status: 429, retryable: true });
  });

  it("kodiert Absendernamen mit Umlauten nach RFC 2047", () => {
    expect(formatAddress("a@b.de", "Müller Solar")).toBe("=?UTF-8?B?TcO8bGxlciBTb2xhcg==?= <a@b.de>");
    expect(formatAddress("a@b.de")).toBe("a@b.de");
  });
});
