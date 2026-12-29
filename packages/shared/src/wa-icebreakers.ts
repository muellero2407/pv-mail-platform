/**
 * WhatsApp-Eisbrecher (Meta „conversational components“, geprüft 2026-12-29):
 * bis zu 4 antippbare Texte, je höchstens 80 Zeichen, keine Emojis; erscheinen beim ersten Chat mit der Nummer.
 * Ein angetippter Eisbrecher kommt als normale Textnachricht an (text.body = Eisbrecher-Text) → Erkennung per Textvergleich.
 * Je Eisbrecher legt das Team fest: automatische Antwort, Anfrage anlegen (+ Interesse), Team benachrichtigen.
 */

export const WA_ICEBREAKER_MAX = 4;
export const WA_ICEBREAKER_TEXT_MAX = 80;
export const WA_AUTO_REPLY_MAX = 1000;
/** Gleicher Eisbrecher derselben Person binnen dieser Tage → keine zweite Anfrage/Benachrichtigung. */
export const WA_ICEBREAKER_DEDUPE_DAYS = 7;

export interface WaIceBreaker {
  id: string;
  text: string;
  reply: string;
  createLead: boolean;
  interest: string | null;
  notify: boolean;
  /** Empfänger der Benachrichtigung (kommagetrennt); leer = LEAD_NOTIFY_EMAIL. */
  notifyTo: string;
}

export interface WaIceBreakerSettings {
  items: WaIceBreaker[];
  /** Zusatz zur automatischen Antwort außerhalb Mo–Fr 9–17 Uhr (deutsche Zeit); leer = kein Zusatz. */
  afterHoursNote: string;
}

export const DEFAULT_AFTER_HOURS_NOTE = "Unser Team ist gerade nicht im Büro – wir melden uns am nächsten Werktag bei Ihnen.";

export const DEFAULT_WA_ICEBREAKER_SETTINGS: WaIceBreakerSettings = { items: [], afterHoursNote: DEFAULT_AFTER_HOURS_NOTE };

/** Vorschlag für die erste Einrichtung (das Team passt die Texte an). */
export const SUGGESTED_WA_ICEBREAKERS: Omit<WaIceBreaker, "id">[] = [
  {
    text: "Ich interessiere mich für eine PV-Anlage",
    reply: "Danke für Ihr Interesse! Ein Berater meldet sich in Kürze bei Ihnen. Schreiben Sie uns gern schon Ihre PLZ und ob es um ein Einfamilienhaus geht.",
    createLead: true,
    interest: "Photovoltaik",
    notify: true,
    notifyTo: "",
  },
  {
    text: "Ich möchte einen Stromspeicher nachrüsten",
    reply: "Gern! Ein Berater meldet sich in Kürze. Hilfreich vorab: Größe Ihrer PV-Anlage (kWp) und das Jahr der Inbetriebnahme.",
    createLead: true,
    interest: "Stromspeicher",
    notify: true,
    notifyTo: "",
  },
  {
    text: "Frage zu meiner bestehenden Anlage",
    reply: "Danke für Ihre Nachricht! Beschreiben Sie uns kurz Ihr Anliegen – unser Service meldet sich bei Ihnen.",
    createLead: false,
    interest: null,
    notify: true,
    notifyTo: "",
  },
  {
    text: "Bitte um Rückruf",
    reply: "Gern rufen wir Sie zurück! Wann sind Sie am besten erreichbar?",
    createLead: true,
    interest: null,
    notify: true,
    notifyTo: "",
  },
];

// Emojis/Bildzeichen (Meta: „Emojis are not supported“).
const EMOJI_RE = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}]/u;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function hasEmoji(s: string): boolean {
  return EMOJI_RE.test(s);
}

/** Vergleichsform: Leerraum zusammengefasst, ohne Groß/klein, ohne Satzzeichen am Ende. */
export function iceBreakerKey(s: string): string {
  return s.normalize("NFC").replace(/\s+/g, " ").trim().replace(/[.!?…]+$/u, "").toLocaleLowerCase("de-DE");
}

export function cleanNotifyTo(v: unknown): string {
  return String(v ?? "")
    .split(/[,;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => EMAIL_RE.test(s))
    .slice(0, 5)
    .join(", ");
}

export type WaIceBreakerError = { index: number; field: "text" | "reply"; message: string };

/** Prüft und bereinigt die Einstellungen. Fehler werden gesammelt (Anzeige im Formular). */
export function normalizeWaIceBreakers(raw: unknown, makeId: () => string = () => Math.random().toString(36).slice(2, 12)): {
  settings: WaIceBreakerSettings;
  errors: WaIceBreakerError[];
} {
  const r = (raw && typeof raw === "object" ? raw : {}) as { items?: unknown; afterHoursNote?: unknown };
  const errors: WaIceBreakerError[] = [];
  const items: WaIceBreaker[] = [];
  const seen = new Set<string>();
  const list = Array.isArray(r.items) ? r.items : [];
  list.slice(0, WA_ICEBREAKER_MAX + 10).forEach((x, index) => {
    const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    const text = String(o.text ?? "").replace(/\s+/g, " ").trim();
    const reply = String(o.reply ?? "").replace(/\r\n/g, "\n").trim();
    if (!text && !reply) return; // leere Zeile ignorieren
    if (!text) errors.push({ index, field: "text", message: "Text fehlt." });
    else if (text.length > WA_ICEBREAKER_TEXT_MAX) errors.push({ index, field: "text", message: `Höchstens ${WA_ICEBREAKER_TEXT_MAX} Zeichen.` });
    else if (hasEmoji(text)) errors.push({ index, field: "text", message: "WhatsApp erlaubt hier keine Emojis." });
    else if (seen.has(iceBreakerKey(text))) errors.push({ index, field: "text", message: "Diesen Text gibt es schon." });
    if (reply.length > WA_AUTO_REPLY_MAX) errors.push({ index, field: "reply", message: `Höchstens ${WA_AUTO_REPLY_MAX} Zeichen.` });
    seen.add(iceBreakerKey(text));
    const id = typeof o.id === "string" && /^[A-Za-z0-9_-]{4,40}$/.test(o.id) ? o.id : makeId();
    const interest = typeof o.interest === "string" && o.interest.trim() ? o.interest.trim().slice(0, 60) : null;
    items.push({ id, text, reply, createLead: o.createLead === true, interest, notify: o.notify === true, notifyTo: cleanNotifyTo(o.notifyTo) });
  });
  if (items.length > WA_ICEBREAKER_MAX) errors.push({ index: WA_ICEBREAKER_MAX, field: "text", message: `WhatsApp erlaubt höchstens ${WA_ICEBREAKER_MAX} Eisbrecher.` });
  const note = typeof r.afterHoursNote === "string" ? r.afterHoursNote.replace(/\r\n/g, "\n").trim().slice(0, 300) : DEFAULT_AFTER_HOURS_NOTE;
  return { settings: { items: items.slice(0, WA_ICEBREAKER_MAX), afterHoursNote: note }, errors };
}

/** Eisbrecher zu einer eingehenden Nachricht (genau der Text, Groß/klein und Leerraum egal). */
export function matchIceBreaker(body: string | null | undefined, items: WaIceBreaker[]): WaIceBreaker | null {
  if (!body) return null;
  const k = iceBreakerKey(body);
  if (!k) return null;
  return items.find((i) => iceBreakerKey(i.text) === k) ?? null;
}

/** Automatische Antwort, außerhalb der Geschäftszeit mit Zusatz. Leer = keine Antwort. */
export function iceBreakerReplyText(item: WaIceBreaker, afterHoursNote: string, inBusinessHours: boolean): string {
  if (!item.reply) return "";
  return !inBusinessHours && afterHoursNote ? `${item.reply}\n\n${afterHoursNote}` : item.reply;
}
