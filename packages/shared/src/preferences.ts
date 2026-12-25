/**
 * Newsletter-Einstellungen der Empfänger („Themenwahl statt Abmeldung“).
 * Über den Abmeldelink kann der Empfänger statt sich ganz abzumelden Themen abwählen, seltener Post bekommen
 * oder 3 Monate pausieren. Gilt für Newsletter (nicht für Automations-Mails und Antworten auf Anfragen).
 * Themenliste in settings (key "newsletter_topics"), je Newsletter ein Thema (campaigns.topic_id, NULL = allgemein).
 */

export interface NewsletterTopic {
  id: string;
  name: string;
  /** Kurze Erklärung auf der Einstellungsseite des Empfängers. */
  description: string;
}

export const MAX_TOPICS = 12;

export const DEFAULT_TOPICS: NewsletterTopic[] = [
  { id: "pv-speicher", name: "Photovoltaik & Speicher", description: "Neue Technik, Nachrüsten, Tipps für Ihre Anlage" },
  { id: "waermepumpe", name: "Wärmepumpe & Heizen", description: "Heizen mit eigenem Strom, Austausch alter Heizungen" },
  { id: "emobilitaet", name: "E-Mobilität & Wallbox", description: "Laden mit Sonnenstrom zu Hause" },
  { id: "foerderung", name: "Förderung & Strompreise", description: "Förderprogramme, Einspeisevergütung, Stromtarife" },
  { id: "service", name: "Wartung & Service", description: "Pflege, Prüfung und Garantie Ihrer Anlage" },
  { id: "aktionen", name: "Aktionen & Veranstaltungen", description: "Angebote, Infoabende, Messen" },
];

export type NewsletterFrequency = "all" | "monthly" | "quarterly";
export const FREQUENCIES: NewsletterFrequency[] = ["all", "monthly", "quarterly"];
export const FREQUENCY_LABEL: Record<NewsletterFrequency, string> = {
  all: "Jeden Newsletter",
  monthly: "Höchstens einmal im Monat",
  quarterly: "Höchstens einmal im Quartal",
};
/**
 * Mindestabstand in Tagen seit dem letzten Newsletter. Etwas unter einem Monat bzw. Quartal,
 * damit ein monatlicher Newsletter an wechselnden Wochentagen nicht ausgelassen wird.
 */
export const FREQUENCY_MIN_DAYS: Record<Exclude<NewsletterFrequency, "all">, number> = { monthly: 25, quarterly: 80 };
export const PAUSE_DAYS = 90;

/** Gründe bei der Abmeldung (freiwillig). */
export const UNSUBSCRIBE_REASONS = {
  too_many: "Zu viele E-Mails",
  not_relevant: "Inhalte passen nicht zu mir",
  never_signed_up: "Ich habe mich nie angemeldet",
  other: "Anderer Grund",
} as const;
export type UnsubscribeReason = keyof typeof UNSUBSCRIBE_REASONS;
export const isUnsubscribeReason = (v: unknown): v is UnsubscribeReason => typeof v === "string" && v in UNSUBSCRIBE_REASONS;

export const isFrequency = (v: unknown): v is NewsletterFrequency => typeof v === "string" && (FREQUENCIES as string[]).includes(v);

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** „Förderung & Strompreise“ → „foerderung-strompreise“. */
export function topicSlug(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30);
  return s || "thema";
}

/**
 * Prüft die Themenliste. Einträge ohne gültige ID bekommen eine aus dem Namen (eindeutig gemacht);
 * vorhandene IDs bleiben, damit Abwahlen der Empfänger und Zuordnungen der Newsletter erhalten bleiben.
 */
export function cleanTopics(raw: unknown): { list: NewsletterTopic[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: "invalid" };
  const out: NewsletterTopic[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const x of raw) {
    if (!x || typeof x !== "object") return { error: "invalid" };
    const o = x as Record<string, unknown>;
    const name = clean(o.name, 60);
    if (!name) continue;
    const key = name.toLocaleLowerCase("de-DE");
    if (names.has(key)) return { error: "duplicate" };
    names.add(key);
    let id = typeof o.id === "string" && /^[a-z0-9-]{1,40}$/.test(o.id) ? o.id : "";
    if (!id || ids.has(id)) {
      const base = topicSlug(name);
      id = base;
      for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
    }
    ids.add(id);
    out.push({ id, name, description: clean(o.description, 120) });
  }
  if (out.length > MAX_TOPICS) return { error: "too_many" };
  return { list: out };
}

/** Bereinigt die Einstellungen eines Empfängers gegen die aktuelle Themenliste. */
export function cleanPreferences(
  raw: { topicsOff?: unknown; frequency?: unknown },
  topics: NewsletterTopic[],
): { topicsOff: string[]; frequency: NewsletterFrequency } {
  const known = new Set(topics.map((t) => t.id));
  const off = Array.isArray(raw.topicsOff) ? raw.topicsOff.filter((x): x is string => typeof x === "string" && known.has(x)) : [];
  return { topicsOff: [...new Set(off)].sort(), frequency: isFrequency(raw.frequency) ? raw.frequency : "all" };
}
