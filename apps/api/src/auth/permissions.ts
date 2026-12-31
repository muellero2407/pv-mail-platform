import type { Permission } from "@pv/shared";

/**
 * Welche Berechtigung braucht eine Admin-Anfrage? Pfad relativ zu /api/admin.
 * Erste passende Regel gewinnt. Eine Liste = eines der Rechte genügt.
 * Lesen (GET) ohne Regel braucht nur „view“ (angemeldet) – das sind Nachschlage-Listen, die mehrere Seiten
 * brauchen (Merkmale, Interessen, Markenvorlage …). Jede nicht aufgeführte ändernde Anfrage braucht
 * „settings:edit“ (sicherer Standard: Systemeinstellungen).
 */
export type Need = Permission | readonly Permission[];
type Rule = [methods: "*" | "GET" | "WRITE" | string[], pattern: RegExp, need: Need];

const RULES: Rule[] = [
  // Benutzerverwaltung und Datensicherung: auch Lesen nur mit eigener Berechtigung.
  ["*", /^\/users(\/|$)/, "users"],
  ["*", /^\/backup(\/|$)/, "export"],

  // Eigene Benachrichtigungen: jede Person für sich selbst.
  ["WRITE", /^\/me\/preferences$/, "view"],

  // ------------------------------------------------------------------ Lesen je Bereich (Unsichtbar = auch keine Daten)
  ["GET", /^\/crm\/contacts(\/|$)/, ["contacts:view"]],
  ["GET", /^\/suppressions(\/|$)/, ["contacts:view", "settings:view"]],
  ["GET", /^\/leads(\/|$)/, "leads:view"],
  ["GET", /^\/whatsapp\/threads(\/|$)/, "whatsapp:view"],
  ["GET", /^\/whatsapp\/(contacts|media)\//, ["contacts:view", "whatsapp:view"]],
  ["GET", /^\/offers(\/|$)/, "offers:view"],
  ["GET", /^\/appointments(\/|$)/, "offers:view"],
  ["GET", /^\/campaigns\/attribution$/, ["newsletter:view", "settings:view"]],
  ["GET", /^\/campaigns(\/(insights|send-time))?$/, "newsletter:view"],
  ["GET", /^\/campaigns\//, ["newsletter:view", "automations:view"]], // Automations-Mails sind Kampagnen
  ["GET", /^\/automations(\/|$)/, "automations:view"],
  ["GET", /^\/segments(\/|$)/, ["segments:view", "newsletter:view", "automations:view"]],
  ["GET", /^\/blog(\/|$)/, ["blog:view", "newsletter:view"]],
  ["GET", /^\/ads(\/|$)/, ["ads:view", "settings:view"]],
  ["GET", /^\/(mastr|grid|custom-fields|survey|newsletter-topics|crm-write|web-visits)\/contacts\//, ["contacts:view"]],
  ["GET", /^\/grid\/search$/, ["contacts:view", "market:view"]],
  ["GET", /^\/(map|mastr|grid|geo)(\/|$)/, ["market:view", "settings:view"]],
  ["GET", /^\/survey\/?$/, ["design:view", "contacts:view"]],
  ["GET", /^\/crm(\/|$)/, "settings:view"],

  // ------------------------------------------------------------------ Reine Prüf-/Vorschau-Anfragen per POST (ändern nichts)
  [["POST"], /^\/segments\/(values|analyze|preview)$/, ["segments:view", "newsletter:view", "automations:view"]],
  [["POST"], /^\/campaigns\/[^/]+\/audience-check$/, ["newsletter:view", "automations:view"]],
  [["POST"], /^\/automations\/trigger-preview$/, "automations:view"],
  [["POST"], /^\/crm\/sync\/step$/, "view"], // geöffnete Photovate-Seite treibt einen laufenden Abgleich voran
  [["POST"], /^\/whatsapp\/templates\/[^/]+\/preview$/, "view"],
  [["POST"], /^\/offers\/mail\/preview$/, "offers:view"],

  // ------------------------------------------------------------------ Blog
  [["POST"], /^\/blog\/(rebuild|[^/]+\/(publish|unpublish))$/, "newsletter.send"],
  ["WRITE", /^\/blog(\/|$)/, "blog:edit"],

  // ------------------------------------------------------------------ Newsletter
  [["POST"], /^\/campaigns\/[^/]+\/(send|unschedule|pause|resume|cancel|ab\/decide)$/, "newsletter.send"],
  ["WRITE", /^\/campaigns\/attribution$/, "settings:edit"],
  ["WRITE", /^\/campaigns(\/|$)/, ["newsletter:edit", "automations:edit"]],
  ["WRITE", /^\/newsletter-ai(\/|$)/, ["newsletter:edit", "automations:edit", "blog:edit"]],
  ["WRITE", /^\/saved-blocks(\/|$)/, ["newsletter:edit", "automations:edit"]],
  ["WRITE", /^\/assets(\/|$)/, ["design:edit", "newsletter:edit", "automations:edit", "blog:edit"]],
  [["POST"], /^\/test-mail$/, ["newsletter:edit", "settings:edit"]],

  // ------------------------------------------------------------------ Zielgruppen, Automationen
  ["WRITE", /^\/segments(\/|$)/, "segments:edit"],
  ["WRITE", /^\/automations(\/|$)/, "automations:edit"],

  // ------------------------------------------------------------------ Kontakte (Kontaktfenster)
  ["WRITE", /^\/(newsletter-topics|custom-fields|grid|mastr)\/contacts\//, "contacts:edit"],
  ["WRITE", /^\/crm-write\/contacts\//, "contacts:edit"],
  [["POST"], /^\/suppressions$/, "contacts:edit"], // Adresse sperren: ja; Sperre aufheben: Sonderrecht „Löschen“
  [["DELETE"], /^\/suppressions(\/|$)/, "delete"],
  [["POST"], /^\/crm\/writeback\/exclude$/, "contacts:edit"],
  [["POST"], /^\/crm\/writeback\/delete$/, "delete"],

  // ------------------------------------------------------------------ Gestaltung & Inhalte (Einstellungen)
  ["WRITE", /^\/(brand|interests|testimonials|tags|newsletter-topics|survey|ai-settings)(\/|$)/, "design:edit"],
  ["WRITE", /^\/whatsapp\/templates(\/|$)/, "design:edit"], // Vorlagen anlegen/abgleichen/löschen

  // ------------------------------------------------------------------ Anfragen, WhatsApp, Angebote
  ["WRITE", /^\/leads\/[^/]+$/, "leads:edit"],
  ["WRITE", /^\/crm-write\/(leads|writes)\//, ["leads:edit", "contacts:edit"]],
  [["DELETE"], /^\/whatsapp\/threads\//, "delete"], // Nachrichten/Verläufe löschen
  ["WRITE", /^\/whatsapp\/threads\//, "whatsapp:edit"], // antworten, zuordnen, erledigt, Vorlage senden, Einwilligung
  ["WRITE", /^\/whatsapp\/contacts\//, ["contacts:edit", "whatsapp:edit", "offers:edit"]], // Kontaktfenster/Angebote: Einwilligung vermerken, Vorlage senden
  ["WRITE", /^\/offers\/(mail|tasks|actions)$/, "offers:edit"],
  ["WRITE", /^\/appointments\/(notices\/[^/]+\/(send|skip|preview)|sync)$/, "offers:edit"],

  // ------------------------------------------------------------------ Markt
  [["POST"], /^\/mastr\/match-step$/, "market:edit"],
  ["WRITE", /^\/mastr\/operators\/(link-suggested|[^/]+\/(link|ignored))$/, "market:edit"],
  [["POST"], /^\/mastr\/registrations$/, ["market:edit", "contacts:edit"]], // Upload auch aus dem Kontaktfenster
  ["WRITE", /^\/mastr\/registrations\/(?!photovate)[^/]+(\/(link|ignored))?$/, "market:edit"],

  // ------------------------------------------------------------------ Werbung steuern (Budget, Pausieren) – kostet Geld
  [["POST"], /^\/ads\/campaigns\/[^/]+\/[^/]+\/preview$/, "ads.control"],
  [["POST"], /^\/ads\/changes\/apply$/, "ads.control"],
];

export function requiredPermission(method: string, path: string): Need {
  const m = method.toUpperCase();
  const read = m === "GET" || m === "HEAD" || m === "OPTIONS";
  for (const [methods, pattern, need] of RULES) {
    const match =
      methods === "*" ? true : methods === "GET" ? read : methods === "WRITE" ? !read : methods.includes(m);
    if (match && pattern.test(path)) return need;
  }
  return read ? "view" : "settings:edit";
}
