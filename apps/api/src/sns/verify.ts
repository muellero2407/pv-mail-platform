import { base64Decode } from "../lib/encoding.js";

/**
 * Prüfung von Amazon-SNS-Nachrichten (HTTP/S-Endpunkt).
 * https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html
 *
 * Ablauf:
 * 1. SigningCertURL muss HTTPS sein und auf sns.<region>.amazonaws.com zeigen.
 * 2. Zertifikat (PEM) laden, öffentlichen Schlüssel (SPKI) aus dem DER extrahieren, Gültigkeit prüfen.
 * 3. Zu signierende Zeichenkette nach Nachrichtentyp aufbauen.
 * 4. RSA-PKCS#1-v1.5-Signatur prüfen (SignatureVersion 1 = SHA-1, 2 = SHA-256).
 */

export interface SnsMessage {
  Type: "Notification" | "SubscriptionConfirmation" | "UnsubscribeConfirmation";
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: "1" | "2";
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  Token?: string;
  SubscribeURL?: string;
  UnsubscribeURL?: string;
}

export type CertFetcher = (url: string) => Promise<string>;

export interface VerifyOptions {
  /** Erlaubte AWS-Regionen für Zertifikat und SubscribeURL (Default: eu-north-1). */
  allowedRegions?: string[];
  fetchCert?: CertFetcher;
  now?: Date;
}

export class SnsVerificationError extends Error {
  override name = "SnsVerificationError";
}

const certCache = new Map<string, { spki: Uint8Array; notBefore: Date; notAfter: Date }>();

export function isAllowedSnsUrl(rawUrl: string, allowedRegions: string[]): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) return false;
  return allowedRegions.some((r) => url.hostname === `sns.${r}.amazonaws.com`);
}

export function parseSnsMessage(raw: string): SnsMessage {
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    throw new SnsVerificationError("Kein gültiges JSON");
  }
  const msg = m as Partial<SnsMessage>;
  const required = ["Type", "MessageId", "TopicArn", "Message", "Timestamp", "SignatureVersion", "Signature", "SigningCertURL"] as const;
  for (const k of required) {
    if (typeof msg[k] !== "string") throw new SnsVerificationError(`Feld ${k} fehlt`);
  }
  if (!["Notification", "SubscriptionConfirmation", "UnsubscribeConfirmation"].includes(msg.Type!)) {
    throw new SnsVerificationError(`Unbekannter Typ ${msg.Type}`);
  }
  return msg as SnsMessage;
}

export function stringToSign(msg: SnsMessage): string {
  const keys =
    msg.Type === "Notification"
      ? (["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"] as const)
      : (["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"] as const);
  let out = "";
  for (const k of keys) {
    const v = msg[k];
    if (v === undefined || v === null) {
      if (k === "Subject") continue; // Subject ist optional
      throw new SnsVerificationError(`Feld ${k} fehlt für Signatur`);
    }
    out += `${k}\n${v}\n`;
  }
  return out;
}

export async function verifySnsMessage(msg: SnsMessage, opts: VerifyOptions = {}): Promise<void> {
  const regions = opts.allowedRegions ?? ["eu-north-1"];
  if (!isAllowedSnsUrl(msg.SigningCertURL, regions) || !new URL(msg.SigningCertURL).pathname.endsWith(".pem")) {
    throw new SnsVerificationError("SigningCertURL nicht erlaubt");
  }
  if (msg.SubscribeURL && !isAllowedSnsUrl(msg.SubscribeURL, regions)) {
    throw new SnsVerificationError("SubscribeURL nicht erlaubt");
  }
  const hash = msg.SignatureVersion === "2" ? "SHA-256" : msg.SignatureVersion === "1" ? "SHA-1" : null;
  if (!hash) throw new SnsVerificationError("SignatureVersion nicht unterstützt");

  let cert = certCache.get(msg.SigningCertURL);
  if (!cert) {
    const fetchCert = opts.fetchCert ?? defaultFetchCert;
    cert = parseCertificate(pemToDer(await fetchCert(msg.SigningCertURL)));
    certCache.set(msg.SigningCertURL, cert);
  }
  const now = opts.now ?? new Date();
  if (now < cert.notBefore || now > cert.notAfter) throw new SnsVerificationError("Zertifikat abgelaufen oder noch nicht gültig");

  const key = await crypto.subtle.importKey("spki", cert.spki, { name: "RSASSA-PKCS1-v1_5", hash }, false, ["verify"]);
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    base64Decode(msg.Signature),
    new TextEncoder().encode(stringToSign(msg)),
  );
  if (!ok) throw new SnsVerificationError("Signatur ungültig");
}

/** Nur für Tests. */
export function clearSnsCertCache(): void {
  certCache.clear();
}

async function defaultFetchCert(url: string): Promise<string> {
  // Workers kennt redirect: "error" nicht → "manual"; Weiterleitungen gelten als Fehler (res.ok ist dann false).
  const res = await fetch(url, { redirect: "manual" });
  if (!res.ok) throw new SnsVerificationError(`Zertifikat nicht ladbar (${res.status})`);
  return res.text();
}

export function pemToDer(pem: string): Uint8Array {
  const m = pem.match(/-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/);
  if (!m?.[1]) throw new SnsVerificationError("Kein PEM-Zertifikat");
  return base64Decode(m[1].replace(/\s+/g, ""));
}

// ---------------------------------------------------------------------------
// Minimaler DER-Leser für X.509: liefert SPKI und Gültigkeitszeitraum.
// ---------------------------------------------------------------------------
interface Tlv {
  tag: number;
  start: number; // Beginn des gesamten TLV
  valueStart: number;
  end: number; // exklusiv
}

function readTlv(buf: Uint8Array, pos: number): Tlv {
  const tag = buf[pos];
  let len = buf[pos + 1];
  if (tag === undefined || len === undefined) throw new SnsVerificationError("DER: unerwartetes Ende");
  let p = pos + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4) throw new SnsVerificationError("DER: Länge nicht unterstützt");
    len = 0;
    for (let i = 0; i < n; i++) len = (len << 8) | buf[p++]!;
  }
  const end = p + len;
  if (end > buf.length) throw new SnsVerificationError("DER: Länge überschreitet Puffer");
  return { tag, start: pos, valueStart: p, end };
}

function children(buf: Uint8Array, parent: Tlv): Tlv[] {
  const out: Tlv[] = [];
  let p = parent.valueStart;
  while (p < parent.end) {
    const t = readTlv(buf, p);
    out.push(t);
    p = t.end;
  }
  return out;
}

function parseTime(buf: Uint8Array, t: Tlv): Date {
  const s = new TextDecoder().decode(buf.subarray(t.valueStart, t.end));
  // UTCTime (0x17): YYMMDDHHMMSSZ, GeneralizedTime (0x18): YYYYMMDDHHMMSSZ
  const full = t.tag === 0x17 ? (Number(s.slice(0, 2)) >= 50 ? "19" : "20") + s : s;
  const iso = `${full.slice(0, 4)}-${full.slice(4, 6)}-${full.slice(6, 8)}T${full.slice(8, 10)}:${full.slice(10, 12)}:${full.slice(12, 14)}Z`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new SnsVerificationError("DER: ungültiges Datum");
  return d;
}

export function parseCertificate(der: Uint8Array): { spki: Uint8Array; notBefore: Date; notAfter: Date } {
  const cert = readTlv(der, 0);
  const [tbs] = children(der, cert);
  if (!tbs || tbs.tag !== 0x30) throw new SnsVerificationError("DER: kein TBSCertificate");
  const fields = children(der, tbs);
  // Optionales [0] version
  const offset = fields[0]?.tag === 0xa0 ? 1 : 0;
  // serial, signature, issuer, validity, subject, subjectPublicKeyInfo
  const validity = fields[offset + 3];
  const spki = fields[offset + 5];
  if (!validity || !spki || validity.tag !== 0x30 || spki.tag !== 0x30) {
    throw new SnsVerificationError("DER: Zertifikatsstruktur unerwartet");
  }
  const [nb, na] = children(der, validity);
  if (!nb || !na) throw new SnsVerificationError("DER: Gültigkeit fehlt");
  return {
    spki: der.slice(spki.start, spki.end),
    notBefore: parseTime(der, nb),
    notAfter: parseTime(der, na),
  };
}
