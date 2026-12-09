/** Kanäle, über die die Plattform Nachrichten verschickt. */
export const CHANNELS = ["email", "whatsapp", "sms"] as const;
export type Channel = (typeof CHANNELS)[number];

/** Status eines Kontakts in Bezug auf Marketing-Kommunikation. */
export const CONTACT_STATUSES = [
  /** Keine Newsletter-Einwilligung (Standard, z. B. CRM-Kontakte). */
  "none",
  "pending",
  "subscribed",
  "unsubscribed",
  "bounced",
  "complained",
] as const;
export type ContactStatus = (typeof CONTACT_STATUSES)[number];

export type SuppressionReason = "hard_bounce" | "complaint" | "unsubscribe" | "manual";

export type MessageKind = "campaign" | "automation" | "transactional" | "test";

/** Normalisiert eine E-Mail-Adresse für Vergleiche und Sperrlisten. */
export function normalizeEmail(input: string): string {
  return input.trim().toLowerCase();
}

/** Sehr einfache Syntaxprüfung; die echte Prüfung übernimmt der Mailserver. */
export function isValidEmail(input: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.trim()) && input.length <= 254;
}

/** Normalisiert eine Adresse passend zum Kanal. */
export function normalizeAddress(channel: Channel, address: string): string {
  if (channel === "email") return normalizeEmail(address);
  // Telefonnummern: Leerzeichen, Klammern, Bindestriche entfernen; E.164 wird in Phase 7 erzwungen.
  return address.replace(/[\s()\-]/g, "");
}
