import type { Permission } from "@pv/shared";

/**
 * Welche Berechtigung braucht eine Admin-Anfrage? Pfad relativ zu /api/admin.
 * Erste passende Regel gewinnt. Lesen (GET) braucht sonst nur „view“,
 * jede nicht aufgeführte ändernde Anfrage braucht „settings“ (sicherer Standard: nur Administratoren).
 */
type Rule = [methods: "*" | "GET" | "WRITE" | string[], pattern: RegExp, permission: Permission];

const RULES: Rule[] = [
  // Benutzerverwaltung und Datensicherung: auch Lesen nur mit eigener Berechtigung.
  ["*", /^\/users(\/|$)/, "users"],
  ["*", /^\/backup(\/|$)/, "export"],

  // Eigene Benachrichtigungen: jede Person für sich selbst.
  ["WRITE", /^\/me\/preferences$/, "view"],

  // Reine Prüf-/Vorschau-Anfragen per POST (ändern nichts).
  [["POST"], /^\/segments\/(values|analyze|preview)$/, "view"],
  [["POST"], /^\/campaigns\/[^/]+\/audience-check$/, "view"],
  [["POST"], /^\/automations\/trigger-preview$/, "view"],
  [["POST"], /^\/crm\/sync\/step$/, "view"], // geöffnete Photovate-Seite treibt einen laufenden Abgleich voran

  // Blog: Veröffentlichen wie Newsletter-Versand
  [["POST"], /^\/blog\/(rebuild|[^/]+\/(publish|unpublish))$/, "newsletter.send"],
  ["WRITE", /^\/blog(\/|$)/, "content.edit"],

  // Newsletter
  [["POST"], /^\/campaigns\/[^/]+\/(send|unschedule|pause|resume|cancel|ab\/decide)$/, "newsletter.send"],
  ["WRITE", /^\/campaigns\/attribution$/, "settings"],
  ["WRITE", /^\/(campaigns|newsletter-ai|ai-settings)(\/|$)/, "content.edit"],
  ["WRITE", /^\/newsletter-topics\/contacts\//, "contacts.edit"],
  ["WRITE", /^\/(segments|saved-blocks|brand|assets|interests|testimonials|tags|newsletter-topics|survey)(\/|$)/, "content.edit"],
  [["POST"], /^\/test-mail$/, "content.edit"],

  // Automationen
  ["WRITE", /^\/automations(\/|$)/, "automations.edit"],

  // Kontakte und Anfragen
  [["DELETE"], /^\/whatsapp\/threads\//, "settings"], // Nachrichten/Verläufe löschen: nur Administratoren
  ["WRITE", /^\/whatsapp\/threads\//, "contacts.edit"], // WhatsApp-Postfach: antworten, zuordnen, erledigt, Vorlage senden, Einwilligung
  ["WRITE", /^\/whatsapp\/contacts\//, "contacts.edit"], // Kontaktfenster: Einwilligung vermerken, Vorlage senden
  [["POST"], /^\/whatsapp\/templates\/[^/]+\/preview$/, "view"],
  ["WRITE", /^\/whatsapp\/templates(\/|$)/, "content.edit"], // Vorlagen anlegen/abgleichen/löschen
  ["WRITE", /^\/leads\/[^/]+$/, "contacts.edit"],
  ["WRITE", /^\/crm-write\/(leads|contacts|writes)\//, "contacts.edit"],
  ["WRITE", /^\/offers\/(mail|tasks|actions)$/, "contacts.edit"], // Offene Angebote: Nachfass-Mail, Aufgaben, Protokoll
  ["WRITE", /^\/custom-fields\/contacts\//, "contacts.edit"],
  ["WRITE", /^\/grid\/contacts\//, "contacts.edit"],
  ["WRITE", /^\/mastr\/contacts\//, "contacts.edit"],
  [["POST"], /^\/mastr\/match-step$/, "contacts.edit"],
  ["WRITE", /^\/mastr\/operators\/(link-suggested|[^/]+\/(link|ignored))$/, "contacts.edit"],
  [["POST"], /^\/mastr\/registrations$/, "contacts.edit"],
  ["WRITE", /^\/mastr\/registrations\/(?!photovate)[^/]+(\/(link|ignored))?$/, "contacts.edit"],
  [["POST"], /^\/suppressions$/, "contacts.edit"], // Adresse sperren: ja; Sperre aufheben: nur Administratoren
  [["POST"], /^\/crm\/writeback\/exclude$/, "contacts.edit"],

  // Werbung steuern (Budget, Pausieren) – kostet Geld
  [["POST"], /^\/ads\/campaigns\/[^/]+\/[^/]+\/preview$/, "ads.control"],
  [["POST"], /^\/ads\/changes\/apply$/, "ads.control"],
];

export function requiredPermission(method: string, path: string): Permission {
  const m = method.toUpperCase();
  const read = m === "GET" || m === "HEAD" || m === "OPTIONS";
  for (const [methods, pattern, permission] of RULES) {
    const match =
      methods === "*" ? true : methods === "GET" ? read : methods === "WRITE" ? !read : methods.includes(m);
    if (match && pattern.test(path)) return permission;
  }
  return read ? "view" : "settings";
}
