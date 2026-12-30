/**
 * Offene Angebote: Nachfass-Mail mit WhatsApp-Link.
 * Die Mail geht auch an Kontakte ohne Newsletter-Einwilligung – sie darf sich deshalb nur um das konkrete Angebot drehen.
 */

/** Platzhalter, die nur in der Nachfass-Mail gelten (zusätzlich zu den normalen Kontakt-Platzhaltern). */
export const OFFER_PLACEHOLDERS: { key: string; label: string; example: string }[] = [
  { key: "projekt_nr", label: "Projektnummer", example: "P-2412" },
  { key: "projektart", label: "Projektart", example: "Photovoltaik" },
  { key: "absender", label: "Ihr Name (wer sendet)", example: "Max Beispiel" },
];

/** Zeile, an der der WhatsApp-Knopf erscheint (muss genau einmal im Text stehen). */
export const OFFER_WA_BUTTON = "{{whatsapp_knopf}}";

/** Fester Hinweis unter dem Knopf (Teil des Nachweises, nicht änderbar). */
export const OFFER_WA_HINT =
  "Ein Tipp öffnet WhatsApp mit einer vorbereiteten Nachricht. Mit dem Absenden willigen Sie ein, dass wir Sie per WhatsApp kontaktieren dürfen. Sie können das jederzeit mit „Stopp“ beenden.";

export interface OfferMailText {
  subject: string;
  body: string;
}

export const DEFAULT_OFFER_MAIL: OfferMailText = {
  subject: "Ihr Angebot {{projekt_nr|}} – Fragen? Gern auch per WhatsApp",
  body: [
    "{{briefanrede}},",
    "",
    "vor einigen Tagen haben wir Ihnen Ihr Angebot für {{projektart|Ihr Projekt}} geschickt. Haben Sie Fragen dazu, oder sollen wir etwas anpassen?",
    "",
    "Wenn es Ihnen lieber ist, erreichen Sie uns jetzt auch per WhatsApp – für Rückfragen, Fotos (z. B. vom Zählerschrank) und Terminabsprachen:",
    "",
    OFFER_WA_BUTTON,
    "",
    "Viele Grüße",
    "{{absender}}",
  ].join("\n"),
};

export const OFFER_MAIL_LIMITS = { subject: 150, body: 3000 };
/** Gleicher Kontakt bekommt die Nachfass-Mail höchstens einmal in diesem Zeitraum. */
export const OFFER_MAIL_GAP_DAYS = 14;

/** Prüft/bereinigt den Text. Liefert Fehlercode oder den bereinigten Text. */
export function normalizeOfferMail(raw: unknown): OfferMailText | { error: string } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const subject = typeof r.subject === "string" ? r.subject.replace(/\s+/g, " ").trim() : "";
  const body = typeof r.body === "string" ? r.body.replace(/\r\n?/g, "\n").trim() : "";
  if (!subject) return { error: "subject_required" };
  if (subject.length > OFFER_MAIL_LIMITS.subject) return { error: "subject_too_long" };
  if (!body) return { error: "body_required" };
  if (body.length > OFFER_MAIL_LIMITS.body) return { error: "body_too_long" };
  const buttons = body.split(OFFER_WA_BUTTON).length - 1;
  if (buttons !== 1) return { error: "button_required" };
  return { subject, body };
}

/** Ersetzt die Angebots-Platzhalter ({{projekt_nr}}, {{projektart}}, {{absender}}, auch mit |Ersatz). */
export function fillOfferPlaceholders(text: string, values: Record<string, string | null | undefined>, escape: (s: string) => string = (s) => s): string {
  return text.replace(/\{\{\s*(projekt_nr|projektart|absender)\s*(?:\|([^}]*))?\}\}/gi, (_all, key: string, fallback: string | undefined) => {
    const v = (values[key.toLowerCase()] ?? "").trim();
    return v ? escape(v) : escape((fallback ?? "").trim());
  });
}
