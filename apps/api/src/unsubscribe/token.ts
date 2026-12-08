import { base64UrlDecode, base64UrlEncode } from "../lib/encoding.js";

/**
 * Abmelde-Token: "<messageId>.<HMAC-SHA256>".
 * Enthält bewusst keine personenbezogenen Daten (keine E-Mail im Link);
 * Adresse und Kontakt werden über die Nachricht nachgeschlagen.
 */
const CONTEXT = "unsubscribe:v1:";

async function hmacKey(secret: string): Promise<CryptoKey> {
  if (!secret || secret.length < 32) {
    throw new Error("UNSUBSCRIBE_SECRET fehlt oder ist kürzer als 32 Zeichen.");
  }
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function createUnsubscribeToken(secret: string, messageId: string): Promise<string> {
  const key = await hmacKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(CONTEXT + messageId));
  return `${messageId}.${base64UrlEncode(sig)}`;
}

/** Gibt die messageId zurück, wenn das Token gültig ist, sonst null. Konstante Laufzeit über subtle.verify. */
export async function verifyUnsubscribeToken(secret: string, token: string): Promise<string | null> {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const messageId = token.slice(0, dot);
  if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(messageId)) return null;
  let sig: Uint8Array;
  try {
    sig = base64UrlDecode(token.slice(dot + 1));
  } catch {
    return null;
  }
  if (sig.length !== 32) return null;
  const key = await hmacKey(secret);
  const ok = await crypto.subtle.verify("HMAC", key, sig, new TextEncoder().encode(CONTEXT + messageId));
  return ok ? messageId : null;
}

export function unsubscribeUrl(publicBaseUrl: string, token: string): string {
  return `${publicBaseUrl.replace(/\/+$/, "")}/u/${token}`;
}

/** Header nach RFC 2369 / RFC 8058 (One-Click). */
export function listUnsubscribeHeaders(url: string): Record<string, string> {
  return {
    "List-Unsubscribe": `<${url}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}
