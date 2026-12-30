/**
 * WhatsApp: Einwilligung (Opt-in) und Nachrichtenvorlagen (2026-12-30, Wunsch des Nutzers „ABC“).
 *
 * Meta (Get opt-in for WhatsApp, geprüft 2026-12-30): Unternehmen müssen vor dem Anschreiben eine Einwilligung einholen,
 * klar sagen, dass Nachrichten per WhatsApp kommen, und den Firmennamen nennen. Eigene Nachrichten außerhalb des
 * 24-Stunden-Fensters gehen nur als geprüfte Vorlage (POST /<WABA>/message_templates; Kategorie UTILITY oder MARKETING;
 * BODY ≤ 1.024 Zeichen; FOOTER ≤ 60 Zeichen ohne Variablen; Schnellantwort-Knöpfe ≤ 40 Zeichen; benannte Variablen
 * {{klein_mit_unterstrich}} mit Beispielwerten). Antworten auf Vorlagen-Knöpfe kommen als type "button" mit
 * button.text und context.id = wamid der Vorlage; Antworten auf interaktive Knöpfe als interactive.button_reply {id, title}.
 */
import { iceBreakerKey } from "./wa-icebreakers.js";
import { EXAMPLE_PERSON, placeholderValue, type PersonalData } from "./placeholders.js";

export const WA_CONSENT_VERSION = "2026-12-30";

export type WaConsentStatus = "requested" | "granted" | "declined" | "revoked";
export const WA_CONSENT_STATUS_LABEL: Record<WaConsentStatus, string> = {
  requested: "angefragt",
  granted: "eingewilligt",
  declined: "abgelehnt",
  revoked: "widerrufen",
};

/** Wie die Einwilligung zustande kam (Nachweis). */
export const WA_CONSENT_METHODS = ["whatsapp_button", "chat_button", "link", "phone", "in_person", "paper", "email", "stop_word", "admin"] as const;
export type WaConsentMethod = (typeof WA_CONSENT_METHODS)[number];
export const WA_CONSENT_METHOD_LABEL: Record<WaConsentMethod, string> = {
  whatsapp_button: "Knopf in der Bestätigungsnachricht (nach Formular)",
  chat_button: "Knopf im Chat",
  link: "WhatsApp-Link mit vorbereitetem Text",
  phone: "am Telefon",
  in_person: "persönlich",
  paper: "schriftlich (Papier)",
  email: "per E-Mail",
  stop_word: "„Stopp“ im Chat",
  admin: "vom Team geändert",
};
/** Arten, die das Team im Kontaktfenster von Hand vermerken kann. */
export const WA_MANUAL_METHODS: WaConsentMethod[] = ["phone", "in_person", "paper", "email"];

export interface WaConsentSettings {
  /** Häkchen in den Formularen zeigen und nach dem Absenden automatisch um Bestätigung bitten. */
  enabled: boolean;
  /** Text des Häkchens (wird als Nachweis mitgespeichert). */
  checkboxText: string;
  /** Vorlage (Name bei Meta) für die Bestätigungsanfrage. */
  templateName: string;
  /** Knopf-Beschriftungen der Bestätigungsvorlage – müssen genau den Knöpfen der Vorlage entsprechen. */
  yesLabel: string;
  noLabel: string;
  /** Frage für „Zustimmung erfragen“ im laufenden Chat (kostenlos, mit Knöpfen). */
  askText: string;
  /** Antworten nach „Ja“ / „Nein“ / „Stopp“ (leer = keine Antwort). */
  thanksText: string;
  declinedText: string;
  stopText: string;
  /** Vorausgefüllter Text für den WhatsApp-Link (Bestandskunden). Schickt jemand genau diesen Text, gilt das als Einwilligung. */
  linkText: string;
  /** Unternehmensnummer für den Link (E.164). */
  businessPhone: string;
}

export const DEFAULT_WA_CONSENT: WaConsentSettings = {
  enabled: false,
  checkboxText:
    "Ja, Müller systems darf mich per WhatsApp kontaktieren, z. B. zur Terminabstimmung und zum Austausch von Fotos und Unterlagen. Ich erhalte dazu eine WhatsApp zur Bestätigung. Widerruf jederzeit mit „Stopp“.",
  templateName: "mc_einwilligung",
  yesLabel: "Ja, gerne",
  noLabel: "Nein danke",
  askText:
    "Dürfen wir Sie auch künftig hier per WhatsApp kontaktieren, z. B. für Terminabsprachen und den Austausch von Fotos und Unterlagen? Sie können jederzeit mit „Stopp“ widersprechen.",
  thanksText: "Vielen Dank! Wir melden uns hier bei Ihnen. Mit „Stopp“ können Sie jederzeit widersprechen.",
  declinedText: "Alles klar, wir schreiben Ihnen hier nicht von uns aus. Ihre Nachrichten beantworten wir natürlich trotzdem gern.",
  stopText: "Verstanden – wir schreiben Ihnen per WhatsApp nicht mehr von uns aus.",
  linkText: "Hallo Müller systems, Sie dürfen mich gerne per WhatsApp kontaktieren (z. B. für Termine, Fotos und Unterlagen).",
  businessPhone: "+499761779960",
};

const s = (v: unknown, max: number, dflt: string) => (typeof v === "string" ? v.replace(/\r\n/g, "\n").trim().slice(0, max) : dflt);

export function normalizeWaConsentSettings(raw: unknown): WaConsentSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_WA_CONSENT;
  const phone = s(r.businessPhone, 20, d.businessPhone).replace(/[\s()\-./]/g, "");
  return {
    enabled: r.enabled === true,
    checkboxText: s(r.checkboxText, 500, d.checkboxText) || d.checkboxText,
    templateName: /^[a-z0-9_]{1,100}$/.test(s(r.templateName, 100, "")) ? s(r.templateName, 100, "") : d.templateName,
    yesLabel: s(r.yesLabel, 20, d.yesLabel) || d.yesLabel,
    noLabel: s(r.noLabel, 20, d.noLabel) || d.noLabel,
    askText: s(r.askText, 1000, d.askText) || d.askText,
    thanksText: s(r.thanksText, 1000, d.thanksText),
    declinedText: s(r.declinedText, 1000, d.declinedText),
    stopText: s(r.stopText, 1000, d.stopText),
    linkText: s(r.linkText, 300, d.linkText) || d.linkText,
    businessPhone: /^\+[1-9]\d{6,14}$/.test(phone) ? phone : d.businessPhone,
  };
}

/** Wörter, mit denen jemand per WhatsApp widerspricht (ganze Nachricht, ohne Groß/klein und Satzzeichen). */
export const WA_STOP_WORDS = ["stopp", "stop", "abmelden", "abbestellen", "keine nachrichten mehr"];
export function isWaStopWord(body: string | null | undefined): boolean {
  if (!body) return false;
  return WA_STOP_WORDS.includes(waTextKey(body));
}

/** Vergleichsschlüssel für Texte (Leerraum, Groß/klein, Satzzeichen am Ende egal). */
export function waTextKey(v: string): string {
  return iceBreakerKey(v.replace(/[„“"«»]/g, "")).replace(/[,;:]+$/u, "");
}

/** Deutsche Mobilnummer (015x, 016x, 017x). Ausländische Nummern gelten als möglich. */
export function waLikelyMobile(e164: string | null | undefined): boolean {
  if (!e164 || !/^\+[1-9]\d{6,14}$/.test(e164)) return false;
  if (e164.startsWith("+49")) return /^\+491[5-7]\d{7,10}$/.test(e164);
  return true;
}

/** WhatsApp-Link (Click to Chat) mit vorbereitetem Text. */
export function waChatLink(businessPhone: string, text: string): string {
  return `https://wa.me/${businessPhone.replace(/\D/g, "")}?text=${encodeURIComponent(text)}`;
}

// ---------------------------------------------------------------------------
// Vorlagen
// ---------------------------------------------------------------------------

export type WaTemplateCategory = "UTILITY" | "MARKETING";
export const WA_TEMPLATE_CATEGORY_LABEL: Record<string, string> = {
  UTILITY: "Service",
  MARKETING: "Marketing",
  AUTHENTICATION: "Anmeldung",
};
export const WA_TEMPLATE_STATUS_LABEL: Record<string, string> = {
  APPROVED: "freigegeben",
  PENDING: "in Prüfung",
  REJECTED: "abgelehnt",
  PAUSED: "pausiert",
  DISABLED: "gesperrt",
  IN_APPEAL: "Einspruch läuft",
  LIMIT_EXCEEDED: "Limit erreicht",
  PENDING_DELETION: "wird gelöscht",
  DELETED: "gelöscht",
  ARCHIVED: "archiviert",
};
export const WA_TEMPLATE_BODY_MAX = 1024;
export const WA_TEMPLATE_FOOTER_MAX = 60;
export const WA_TEMPLATE_BUTTON_MAX = 25;
export const WA_TEMPLATE_BUTTONS_MAX = 3;

/** Variablen im Text: {{name}} (benannt) oder {{1}} (nummeriert, nur bei Vorlagen von außerhalb des Cockpits). */
const VAR_RE = /\{\{\s*([a-z_][a-z_]*|\d{1,2})\s*\}\}/g;
export function waTemplateVariables(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(VAR_RE)) if (!out.includes(m[1]!)) out.push(m[1]!);
  return out;
}

/** Variable, die das Cockpit aus den Kontaktdaten füllt (bekannter Platzhalter); sonst „freie“ Variable, die man beim Senden einträgt. */
export function waIsContactVariable(name: string): boolean {
  return placeholderValue(name, {} as PersonalData) !== null && !/^\d+$/.test(name);
}

export interface WaTemplateDraft {
  name: string;
  category: WaTemplateCategory;
  body: string;
  footer: string;
  buttons: string[];
  /** Ersatz je Kontakt-Variable, wenn der Wert beim Kontakt fehlt (Meta verlangt gefüllte Variablen). */
  fallbacks: Record<string, string>;
}
export interface WaTemplateError {
  field: "name" | "category" | "body" | "footer" | "buttons" | "fallbacks";
  message: string;
}

/** Name aus einem Titel: klein, nur a–z, 0–9 und Unterstrich (Meta-Regel). */
export function waTemplateNameFrom(title: string): string {
  return title
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 100);
}

export function normalizeWaTemplateDraft(raw: unknown): { draft: WaTemplateDraft; errors: WaTemplateError[] } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const errors: WaTemplateError[] = [];
  const name = typeof r.name === "string" ? r.name.trim() : "";
  if (!/^[a-z0-9_]{1,100}$/.test(name)) errors.push({ field: "name", message: "Name: nur Kleinbuchstaben, Ziffern und _ (z. B. termin_vorschlag)." });
  const category: WaTemplateCategory = r.category === "MARKETING" ? "MARKETING" : "UTILITY";
  const body = typeof r.body === "string" ? r.body.replace(/\r\n/g, "\n").trim() : "";
  if (!body) errors.push({ field: "body", message: "Bitte einen Text eingeben." });
  else if (body.length > WA_TEMPLATE_BODY_MAX) errors.push({ field: "body", message: `Höchstens ${WA_TEMPLATE_BODY_MAX} Zeichen.` });
  if (/\{\{[^}]*\|/.test(body)) errors.push({ field: "body", message: "Ersatztexte wie {{vorname|…}} gehen hier nicht – bitte unten bei „Wenn leer“ eintragen." });
  const bad = [...body.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map((m) => m[1]!).filter((v) => !/^[a-z_]+$/.test(v));
  if (bad.length) errors.push({ field: "body", message: `Variablen nur mit Kleinbuchstaben und _ schreiben: ${bad.map((b) => `{{${b}}}`).join(", ")}` });
  if (/^\s*\{\{/.test(body) || /\}\}\s*[.!?]?\s*$/.test(body)) errors.push({ field: "body", message: "Der Text sollte nicht mit einer Variablen beginnen oder enden (Meta lehnt das oft ab)." });
  const footer = typeof r.footer === "string" ? r.footer.trim() : "";
  if (footer.length > WA_TEMPLATE_FOOTER_MAX) errors.push({ field: "footer", message: `Fußzeile höchstens ${WA_TEMPLATE_FOOTER_MAX} Zeichen.` });
  if (/\{\{/.test(footer)) errors.push({ field: "footer", message: "Die Fußzeile darf keine Variablen enthalten." });
  const buttons = (Array.isArray(r.buttons) ? r.buttons : [])
    .map((b) => (typeof b === "string" ? b.trim() : ""))
    .filter(Boolean);
  if (buttons.length > WA_TEMPLATE_BUTTONS_MAX) errors.push({ field: "buttons", message: `Höchstens ${WA_TEMPLATE_BUTTONS_MAX} Knöpfe.` });
  if (buttons.some((b) => b.length > WA_TEMPLATE_BUTTON_MAX)) errors.push({ field: "buttons", message: `Knopf-Text höchstens ${WA_TEMPLATE_BUTTON_MAX} Zeichen.` });
  if (new Set(buttons.map(waTextKey)).size !== buttons.length) errors.push({ field: "buttons", message: "Knopf-Texte müssen verschieden sein." });
  const fb = (r.fallbacks && typeof r.fallbacks === "object" ? r.fallbacks : {}) as Record<string, unknown>;
  const fallbacks: Record<string, string> = {};
  for (const v of waTemplateVariables(body)) {
    const f = typeof fb[v] === "string" ? (fb[v] as string).trim().slice(0, 100) : "";
    if (f) fallbacks[v] = f;
  }
  return { draft: { name, category, body, footer, buttons: buttons.slice(0, WA_TEMPLATE_BUTTONS_MAX), fallbacks }, errors };
}

/** Beispielwerte für die Prüfung bei Meta. */
export function waExampleValue(name: string): string {
  const v = placeholderValue(name, EXAMPLE_PERSON);
  if (v) return v;
  const free: Record<string, string> = { termin: "Dienstag, 14.01., 10 Uhr", datum: "14.01.2027", uhrzeit: "10 Uhr", text: "Ihre Unterlagen sind da" };
  return free[name] ?? "Beispiel";
}

/** Werte je Variable für einen Kontakt: Kontaktdaten, sonst eingegebener Wert, sonst Ersatz. Fehlende Variablen in `missing`. */
export function waResolveValues(
  variables: string[],
  person: PersonalData | null,
  given: Record<string, string>,
  fallbacks: Record<string, string>,
): { values: Record<string, string>; missing: string[] } {
  const values: Record<string, string> = {};
  const missing: string[] = [];
  for (const v of variables) {
    const typed = (given[v] ?? "").trim();
    const fromContact = person && waIsContactVariable(v) ? (placeholderValue(v, person) ?? "").trim() : "";
    const val = typed || fromContact || (fallbacks[v] ?? "").trim();
    if (val) values[v] = val.replace(/\s*\n\s*/g, " ").slice(0, 300);
    else missing.push(v);
  }
  return { values, missing };
}

/** Vorschau des fertigen Textes. */
export function waFillTemplate(body: string, values: Record<string, string>): string {
  return body.replace(VAR_RE, (all, name: string) => values[name] ?? all);
}

/** Vorschlag für die Bestätigungsvorlage. */
export const DEFAULT_CONSENT_TEMPLATE: WaTemplateDraft = {
  name: "mc_einwilligung",
  category: "UTILITY",
  body:
    "Guten Tag {{name}},\n\nvielen Dank für Ihre Anfrage bei Müller systems! Sie haben angegeben, dass wir Sie auch per WhatsApp kontaktieren dürfen – zum Beispiel für Terminabsprachen und den Austausch von Fotos und Unterlagen.\n\nBitte bestätigen Sie das kurz mit einem der Knöpfe.",
  footer: "Widerruf jederzeit mit „Stopp“",
  buttons: ["Ja, gerne", "Nein danke"],
  fallbacks: { name: "liebe Kundin, lieber Kunde" },
};

/** Weitere Vorschläge für den Alltag (Terminabstimmung, Rückfragen). */
export const SUGGESTED_WA_TEMPLATES: (WaTemplateDraft & { title: string })[] = [
  {
    title: "Terminvorschlag",
    name: "mc_terminvorschlag",
    category: "UTILITY",
    body: "Guten Tag {{name}},\n\nwir würden gern einen Termin mit Ihnen vereinbaren: {{termin}}.\n\nPasst Ihnen das?",
    footer: "Müller systems GmbH",
    buttons: ["Passt", "Anderer Termin"],
    fallbacks: { name: "liebe Kundin, lieber Kunde" },
  },
  {
    title: "Kurze Rückfrage",
    name: "mc_rueckfrage",
    category: "UTILITY",
    body: "Guten Tag {{name}},\n\nzu Ihrem Projekt bei Müller systems haben wir eine kurze Frage: {{text}}\n\nAntworten Sie einfach hier im Chat.",
    footer: "Müller systems GmbH",
    buttons: [],
    fallbacks: { name: "liebe Kundin, lieber Kunde" },
  },
  {
    title: "Fotos anfordern",
    name: "mc_fotos_anfordern",
    category: "UTILITY",
    body: "Guten Tag {{name}},\n\nfür Ihr Angebot benötigen wir noch ein paar Fotos: {{text}}\n\nSie können sie einfach hier im Chat schicken. Vielen Dank!",
    footer: "Müller systems GmbH",
    buttons: [],
    fallbacks: { name: "liebe Kundin, lieber Kunde" },
  },
];
