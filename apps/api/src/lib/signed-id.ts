import { base64UrlDecode, base64UrlEncode } from "./encoding.js";

/**
 * Signierte IDs für öffentliche Links: "<ulid>.<HMAC-SHA256(context + ulid)>".
 * Keine personenbezogenen Daten im Link. Der Kontext trennt die Verwendungen
 * (Abmeldung, Double-Opt-in …), sodass ein Token nicht für etwas anderes gilt.
 */
async function hmacKey(secret: string): Promise<CryptoKey> {
  if (!secret || secret.length < 32) {
    throw new Error("UNSUBSCRIBE_SECRET fehlt oder ist kürzer als 32 Zeichen.");
  }
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

export async function signId(secret: string, context: string, id: string): Promise<string> {
  const key = await hmacKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(context + id));
  return `${id}.${base64UrlEncode(sig)}`;
}

/** Liefert die ID bei gültiger Signatur, sonst null. Konstante Laufzeit über subtle.verify. */
export async function verifySignedId(secret: string, context: string, token: string): Promise<string | null> {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const id = token.slice(0, dot);
  if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(id)) return null;
  let sig: Uint8Array;
  try {
    sig = base64UrlDecode(token.slice(dot + 1));
  } catch {
    return null;
  }
  if (sig.length !== 32) return null;
  const key = await hmacKey(secret);
  const ok = await crypto.subtle.verify("HMAC", key, sig, new TextEncoder().encode(context + id));
  return ok ? id : null;
}
