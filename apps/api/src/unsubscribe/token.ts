import { signId, verifySignedId } from "../lib/signed-id.js";

/**
 * Abmelde-Token: "<messageId>.<HMAC-SHA256>".
 * Enthält bewusst keine personenbezogenen Daten (keine E-Mail im Link);
 * Adresse und Kontakt werden über die Nachricht nachgeschlagen.
 */
const CONTEXT = "unsubscribe:v1:";

export function createUnsubscribeToken(secret: string, messageId: string): Promise<string> {
  return signId(secret, CONTEXT, messageId);
}

/** Gibt die messageId zurück, wenn das Token gültig ist, sonst null. */
export function verifyUnsubscribeToken(secret: string, token: string): Promise<string | null> {
  return verifySignedId(secret, CONTEXT, token);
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
