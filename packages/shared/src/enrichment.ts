/**
 * Anreicherung aus EIGENEN Daten (keine externen Dienste): Lebenszyklus-Phase, Erstkontakt-Kanal,
 * letzte Aktivität, E-Mail-/Telefon-Art, Interessen aus Anfrageformularen, Hinweise auf abweichende Angaben.
 * Reine Funktionen für API und Admin.
 */

export const LIFECYCLE_STAGES = ["customer", "opportunity", "lead", "subscriber", "contact"] as const;
export type LifecycleStage = (typeof LIFECYCLE_STAGES)[number];
export const LIFECYCLE_LABEL: Record<LifecycleStage, string> = {
  customer: "Kunde (Auftrag)",
  opportunity: "Im Vertrieb (Projekt)",
  lead: "Interessent (Anfrage)",
  subscriber: "Abonnent",
  contact: "Kontakt",
};

export const FIRST_CHANNELS = ["google_ads", "meta_ads", "website", "newsletter_form", "whatsapp", "hubspot", "photovate", "other"] as const;
export type FirstChannel = (typeof FIRST_CHANNELS)[number];
export const FIRST_CHANNEL_LABEL: Record<FirstChannel, string> = {
  google_ads: "Google Ads",
  meta_ads: "Meta (Facebook/Instagram)",
  website: "Website-Anfrage",
  newsletter_form: "Newsletter-Anmeldung",
  whatsapp: "WhatsApp",
  hubspot: "HubSpot-Import",
  photovate: "Photovate",
  other: "sonstige",
};

export const EMAIL_TYPES = ["private", "business", "role"] as const;
export type EmailType = (typeof EMAIL_TYPES)[number];
export const EMAIL_TYPE_LABEL: Record<EmailType, string> = { private: "privat (Freemail)", business: "geschäftlich (eigene Domain)", role: "Sammeladresse (info@ …)" };

export const PHONE_TYPES = ["mobile", "landline", "foreign"] as const;
export type PhoneType = (typeof PHONE_TYPES)[number];
export const PHONE_TYPE_LABEL: Record<PhoneType, string> = { mobile: "Mobil", landline: "Festnetz", foreign: "Ausland" };

export const ACTIVE_WITHIN = ["30", "90", "180", "365"] as const;

/** Deutsche Mobilfunk-Vorwahlen: 015x, 016x, 017x (E.164 +4915…, +4916…, +4917…). */
export function phoneType(phone: string | null | undefined): PhoneType | null {
  const p = (phone ?? "").replace(/[^\d+]/g, "");
  if (!p) return null;
  if (!p.startsWith("+49")) return p.startsWith("+") ? "foreign" : null;
  return /^\+491[567]\d{6,}$/.test(p) ? "mobile" : "landline";
}

const FREEMAIL = new Set([
  "gmail.com", "googlemail.com", "gmx.de", "gmx.net", "gmx.at", "gmx.ch", "gmx.com", "web.de", "t-online.de", "magenta.de",
  "yahoo.com", "yahoo.de", "ymail.com", "hotmail.com", "hotmail.de", "outlook.com", "outlook.de", "live.com", "live.de", "msn.com",
  "icloud.com", "me.com", "mac.com", "aol.com", "aol.de", "freenet.de", "arcor.de", "posteo.de", "posteo.net", "mailbox.org",
  "online.de", "email.de", "proton.me", "protonmail.com", "vodafonemail.de", "kabelmail.de", "1und1.de", "mail.de", "o2online.de",
  "unitybox.de", "ewe.net", "htp-tel.de", "osnanet.de", "bluewin.ch", "gmx.li",
]);
const ROLE = new Set([
  "info", "kontakt", "contact", "office", "mail", "post", "service", "buero", "büro", "verwaltung", "sales", "vertrieb", "team",
  "hallo", "hello", "admin", "buchhaltung", "rechnung", "rechnungen", "einkauf", "zentrale", "anfrage", "anfragen", "noreply", "no-reply",
]);

export function emailType(email: string | null | undefined): EmailType | null {
  const m = /^([^@\s]+)@([^@\s]+\.[^@\s]+)$/.exec((email ?? "").trim().toLowerCase());
  if (!m) return null;
  if (ROLE.has(m[1]!)) return "role";
  return FREEMAIL.has(m[2]!) ? "private" : "business";
}

/** Häufige Tippfehler in Freemail-Domains → Vorschlag (nur Hinweis, nie automatisch ändern). */
const TYPOS: Record<string, string> = {
  "gmial.com": "gmail.com", "gmai.com": "gmail.com", "gamil.com": "gmail.com", "gmail.co": "gmail.com", "gmail.con": "gmail.com", "gmail.cm": "gmail.com",
  "gmx.dee": "gmx.de", "gmx.d": "gmx.de", "gmx.ed": "gmx.de", "gxm.de": "gmx.de", "gmx.nte": "gmx.net",
  "web.dee": "web.de", "wbe.de": "web.de", "web.ed": "web.de", "we.de": "web.de",
  "t-onlien.de": "t-online.de", "t-onine.de": "t-online.de", "tonline.de": "t-online.de", "t-online.com": "t-online.de", "t-onlinde.de": "t-online.de",
  "hotmial.com": "hotmail.com", "hotmai.com": "hotmail.com", "hotmail.con": "hotmail.com", "outlok.com": "outlook.com", "outlook.con": "outlook.com",
  "yaho.de": "yahoo.de", "yahoo.dee": "yahoo.de", "yahooo.de": "yahoo.de", "iclod.com": "icloud.com", "icloud.de": "icloud.com",
  "googlemail.de": "googlemail.com", "freenet.com": "freenet.de",
};
export function emailTypoSuggestion(email: string | null | undefined): string | null {
  const m = /^([^@\s]+)@([^@\s]+)$/.exec((email ?? "").trim().toLowerCase());
  if (!m) return null;
  const fix = TYPOS[m[2]!];
  return fix ? `${m[1]}@${fix}` : null;
}

/** Synonyme in Formular-Antworten → Name aus der Interessen-Liste (nur wenn dort vorhanden). */
const SYNONYMS: [RegExp, string][] = [
  [/\b(pv|photovoltaik|solar(anlage)?|solarstrom)\b/i, "Photovoltaik"],
  [/\b(stromspeicher|speicher|batterie(speicher)?|akku)\b/i, "Stromspeicher"],
  [/\b(wallbox|ladestation|ladesäule|e-?auto|elektroauto)\b/i, "Wallbox"],
  [/\b(wärmepumpe|waermepumpe)\b/i, "Wärmepumpe"],
  [/\b(notstrom|ersatzstrom|blackout)\b/i, "Notstrom"],
  [/\b(förderung|foerderung|finanzierung|kredit)\b/i, "Förderung & Finanzierung"],
  [/\b(wartung|service|reparatur)\b/i, "Wartung & Service"],
];

/**
 * Interessen aus Antworten eines Anfrageformulars. Nur Antworten auf Fragen, die nach Interesse/Thema/Produkt fragen,
 * damit freie Nachrichten nicht falsch ausgelegt werden. Treffer: Name aus der Liste selbst oder ein Synonym.
 */
export function interestsFromAnswers(answers: Record<string, unknown>, list: string[]): string[] {
  const found = new Set<string>();
  for (const [q, a] of Object.entries(answers)) {
    if (typeof a !== "string" || !/interess|thema|themen|produkt|anliegen|wofür|wofuer/i.test(q)) continue;
    const text = a.toLowerCase();
    for (const name of list) if (text.includes(name.toLowerCase())) found.add(name);
    for (const [re, name] of SYNONYMS) if (re.test(a) && list.includes(name)) found.add(name);
  }
  return [...found];
}

export interface LifecycleInput {
  status: string;
  hasLead: boolean;
  hasDeal: boolean;
  hasOrder: boolean;
}

export function lifecycleStage(i: LifecycleInput): LifecycleStage {
  if (i.hasOrder) return "customer";
  if (i.hasDeal) return "opportunity";
  if (i.hasLead) return "lead";
  if (i.status === "subscribed") return "subscriber";
  return "contact";
}

const PAID_MEDIUM = /^(cpc|ppc|paid|paid[_-]?social|paidsocial|display|cpm|ads?)$/i;

/** Kanal einer Anfrage (Werbeklick-Kennung oder bezahltes utm_medium schlägt „Website“). */
export function leadChannel(source: string, clickIdType: string | null, utm: Record<string, unknown>): FirstChannel {
  if (source === "google_ads") return "google_ads";
  if (source === "meta_ads") return "meta_ads";
  if (source === "whatsapp") return "whatsapp";
  if (clickIdType && ["gclid", "gbraid", "wbraid"].includes(clickIdType)) return "google_ads";
  if (clickIdType === "fbclid") return "meta_ads";
  const src = String(utm.utm_source ?? "").toLowerCase();
  if (PAID_MEDIUM.test(String(utm.utm_medium ?? ""))) {
    if (src.includes("google")) return "google_ads";
    if (/facebook|instagram|meta|fb|ig/.test(src)) return "meta_ads";
  }
  return "website";
}

export function channelOfContactSource(source: string | null): FirstChannel {
  switch (source) {
    case "photovate":
      return "photovate";
    case "form":
    case "newsletter_form":
      return "newsletter_form";
    case "hubspot":
    case "hubspot_import":
      return "hubspot";
    case "google_ads":
      return "google_ads";
    case "meta_ads":
      return "meta_ads";
    case "whatsapp":
      return "whatsapp";
    case "landingpage":
    case "website":
      return "website";
    default:
      return "other";
  }
}
