import "reflect-metadata";
import * as x509 from "@peculiar/x509";
import { stringToSign, type SnsMessage } from "../src/sns/verify.js";

x509.cryptoProvider.set(crypto);

export const TOPIC = "arn:aws:sns:eu-central-1:123456789012:ses-events";
export const CERT_URL = "https://sns.eu-central-1.amazonaws.com/SimpleNotificationService-test.pem";

const alg = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256", publicExponent: new Uint8Array([1, 0, 1]), modulusLength: 2048 };

export interface TestSigner {
  certPem: string;
  sign(msg: Omit<SnsMessage, "Signature">): Promise<SnsMessage>;
}

/** Erzeugt ein selbstsigniertes Testzertifikat, das ein "SNS" simuliert. */
export async function createTestSigner(): Promise<TestSigner> {
  const keys = (await crypto.subtle.generateKey(alg, true, ["sign", "verify"])) as CryptoKeyPair;
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: "01",
    name: "CN=sns.amazonaws.com",
    notBefore: new Date(Date.now() - 86_400_000),
    notAfter: new Date(Date.now() + 86_400_000),
    signingAlgorithm: alg,
    keys,
  });
  return {
    certPem: cert.toString("pem"),
    async sign(msg) {
      const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(stringToSign(msg as SnsMessage)));
      let bin = "";
      for (const b of new Uint8Array(sig)) bin += String.fromCharCode(b);
      return { ...msg, Signature: btoa(bin) } as SnsMessage;
    },
  };
}

export function notification(sesEvent: unknown, overrides: Partial<SnsMessage> = {}): Omit<SnsMessage, "Signature"> {
  return {
    Type: "Notification",
    MessageId: crypto.randomUUID(),
    TopicArn: TOPIC,
    Message: JSON.stringify(sesEvent),
    Timestamp: new Date().toISOString(),
    SignatureVersion: "2",
    SigningCertURL: CERT_URL,
    UnsubscribeURL: "https://sns.eu-central-1.amazonaws.com/?Action=Unsubscribe",
    ...overrides,
  };
}

/** SES-Bounce, wie ihn der Mailbox-Simulator (bounce@simulator.amazonses.com) liefert. */
export function sesBounce(address: string, providerMessageId: string, bounceType: "Permanent" | "Transient" = "Permanent") {
  return {
    eventType: "Bounce",
    bounce: {
      bounceType,
      bounceSubType: bounceType === "Permanent" ? "General" : "MailboxFull",
      bouncedRecipients: [{ emailAddress: address, action: "failed", status: "5.1.1", diagnosticCode: "smtp; 550 5.1.1 user unknown" }],
      timestamp: new Date().toISOString(),
      feedbackId: "feedback-1",
    },
    mail: { messageId: providerMessageId, destination: [address] },
  };
}

export function sesComplaint(address: string, providerMessageId: string) {
  return {
    eventType: "Complaint",
    complaint: {
      complainedRecipients: [{ emailAddress: address }],
      complaintFeedbackType: "abuse",
      timestamp: new Date().toISOString(),
      feedbackId: "feedback-2",
    },
    mail: { messageId: providerMessageId, destination: [address] },
  };
}
