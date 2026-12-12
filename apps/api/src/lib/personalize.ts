/**
 * Personalisierung von Newsletter-Inhalten.
 * Platzhalter: {{vorname}}, {{nachname}}, {{email}} – optional mit Ersatztext: {{vorname|liebe Kundin, lieber Kunde}}.
 * {{unsubscribe_url}} bleibt unberührt (setzt der SendService je Nachricht).
 * Im HTML werden die Kontaktdaten maskiert; der Ersatztext stammt aus dem Editor und ist dort bereits maskiert.
 */
export interface PersonalData {
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
}

const TOKEN = /\{\{\s*(vorname|nachname|email)\s*(?:\|([^{}]{0,200}))?\}\}/gi;

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

export function personalize(template: string, data: PersonalData, mode: "html" | "text"): string {
  return template.replace(TOKEN, (_all, name: string, fallback: string | undefined) => {
    const key = name.toLowerCase();
    const raw = (key === "vorname" ? data.firstName : key === "nachname" ? data.lastName : data.email)?.trim() ?? "";
    if (raw) return mode === "html" ? escapeHtml(raw) : raw;
    return (fallback ?? "").trim();
  });
}
