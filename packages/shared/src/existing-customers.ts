/**
 * Bestandskunden-Werbung nach § 7 Abs. 3 UWG (Entscheidung des Nutzers 2026-12-14):
 * Kunden dürfen ohne Einwilligung Werbung für eigene ähnliche Angebote per E-Mail bekommen, wenn
 * die Adresse beim Verkauf erhoben, der Kunde dabei auf sein Widerspruchsrecht hingewiesen wurde
 * (hier: Auftragsbestätigung), er nicht widersprochen hat und JEDE Mail den Hinweis wiederholt.
 * Das ist KEINE Einwilligung: Status bleibt `none`, Kennzeichnung in `contacts.marketing_basis`.
 */
export const EXISTING_CUSTOMER_BASIS = "existing_customer";

export const DEFAULT_CUSTOMER_EVIDENCE =
  "Hinweis auf das Widerspruchsrecht gegen Werbung per E-Mail in der Auftragsbestätigung (§ 7 Abs. 3 UWG).";

export const EVIDENCE_LIMITS = { min: 10, max: 500 } as const;

/** Pflichthinweis in jeder Mail an Bestandskunden (steht direkt vor dem Abmeldelink). */
export const OBJECTION_NOTICE =
  "Sie erhalten diese E-Mail, weil Sie bei uns Kunde sind. Sie können der Verwendung Ihrer E-Mail-Adresse für Werbung jederzeit widersprechen, ohne dass Ihnen hierfür andere als die Übermittlungskosten nach den Basistarifen entstehen – über den folgenden Link oder per Antwort auf diese E-Mail.";

export interface ExistingCustomerSettings {
  evidence: string;
  markedAt: string | null;
  markedBy: string | null;
}

export function normalizeEvidence(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim().replace(/\s+/g, " ");
  return t.length >= EVIDENCE_LIMITS.min && t.length <= EVIDENCE_LIMITS.max ? t : null;
}
