/**
 * Persönliche Einstellungen je Teammitglied (settings key `user_prefs`, Schlüssel = E-Mail kleingeschrieben).
 * Jede Person entscheidet selbst; ohne Eintrag gelten die Standardwerte.
 * Neue Mail-Arten sind standardmäßig AUS (niemand bekommt plötzlich mehr Mails), die WhatsApp-Mails
 * zu eigenen Gesprächen standardmäßig AN.
 */

export type DigestMode = "off" | "daily" | "weekdays";
export type WaStartFilter = "open" | "mine";
export type StartPage = "start" | "kontakte" | "leads" | "whatsapp" | "angebote" | "newsletter" | "automationen" | "werbung" | "karte";

export interface UserPrefs {
  /** E-Mail, wenn mir ein WhatsApp-Gespräch zugewiesen wird. */
  waAssignedMail: boolean;
  /** E-Mail, wenn in einem mir zugewiesenen WhatsApp-Gespräch eine neue Nachricht ankommt. */
  waMessageMail: boolean;

  /** E-Mail bei neuer Anfrage (zusätzlich zur Team-Mail an die Sammeladresse). */
  leadMail: boolean;
  /** Nur Anfragen mit diesen Interessen (leer = alle). */
  leadInterests: string[];
  /** Nur Anfragen aus diesen Quellen (landingpage, google_ads, meta_ads, whatsapp; leer = alle). */
  leadSources: string[];
  /** Nur Anfragen bis zu dieser Entfernung (km Luftlinie zum Firmensitz; null = egal; ohne PLZ immer dabei). */
  leadMaxKm: number | null;
  /** E-Mail, wenn ein Kontakt durch das Lead-Scoring „heiß“ wird. */
  hotMail: boolean;
  /** E-Mail bei kritischer Zufriedenheitsbewertung (0–6). */
  npsMail: boolean;
  /** E-Mail bei Newsletter-Ereignissen (versendet, A/B-Test entschieden). */
  newsletterMail: boolean;
  /** E-Mail bei Störungen (Photovate, Datensicherung, Werbekonten) – nur mit Recht „Einstellungen“. */
  alertMail: boolean;

  /** Tageszusammenfassung „Heute zu tun“ per Mail. */
  digest: DigestMode;
  /** Stunde (Berliner Zeit) der Tageszusammenfassung, 5–11. */
  digestHour: number;

  /** Abwesend (Urlaub) von–bis einschließlich, JJJJ-MM-TT; beide null = anwesend. */
  awayFrom: string | null;
  awayUntil: string | null;
  /** Vertretung während der Abwesenheit (E-Mail eines Teammitglieds) – bekommt meine Benachrichtigungen. */
  deputy: string | null;

  /** Ruhezeit: keine Mails in diesem Zeitraum (Berliner Zeit); was anfällt, kommt gesammelt danach. */
  quietEnabled: boolean;
  quietStart: string; // "HH:MM"
  quietEnd: string; // "HH:MM"
  /** Mit eingeschalteter Ruhezeit: auch am Wochenende (Sa/So) ganztägig keine Mails. */
  quietWeekends: boolean;

  /** WhatsApp: Unterschrift unter Antworten, z. B. „Sabine, Müller systems“. */
  waSignature: string;
  /** Unterschrift automatisch anhängen (im Eingabefeld abwählbar). */
  waSignatureAuto: boolean;
  /** Eigene Schnellantworten im WhatsApp-Postfach. */
  waQuickReplies: string[];
  /** Postfach öffnet mit diesem Filter. */
  waStartFilter: WaStartFilter;

  /** Seite nach dem Anmelden. */
  startPage: StartPage;
}

export const DEFAULT_USER_PREFS: UserPrefs = {
  waAssignedMail: true,
  waMessageMail: true,
  leadMail: false,
  leadInterests: [],
  leadSources: [],
  leadMaxKm: null,
  hotMail: false,
  npsMail: false,
  newsletterMail: false,
  alertMail: false,
  digest: "off",
  digestHour: 8,
  awayFrom: null,
  awayUntil: null,
  deputy: null,
  quietEnabled: false,
  quietStart: "18:00",
  quietEnd: "07:00",
  quietWeekends: true,
  waSignature: "",
  waSignatureAuto: false,
  waQuickReplies: [],
  waStartFilter: "open",
  startPage: "start",
};

/** Höchstens eine Mail je Gespräch in diesem Abstand (Minuten), damit ein laufender Chat nicht zur Mailflut wird. */
export const WA_MESSAGE_MAIL_GAP_MIN = 30;
export const MAX_QUICK_REPLIES = 20;
export const MAX_QUICK_REPLY_LENGTH = 500;
export const MAX_SIGNATURE_LENGTH = 80;
export const LEAD_SOURCES_FOR_PREFS = ["landingpage", "google_ads", "meta_ads", "whatsapp"] as const;

export const START_PAGES: { id: StartPage; label: string; hash: string }[] = [
  { id: "start", label: "Start (Heute zu tun)", hash: "#/" },
  { id: "kontakte", label: "Kontakte", hash: "#/kontakte" },
  { id: "leads", label: "Anfragen", hash: "#/leads" },
  { id: "whatsapp", label: "WhatsApp-Postfach", hash: "#/whatsapp" },
  { id: "angebote", label: "Offene Angebote", hash: "#/angebote" },
  { id: "newsletter", label: "Newsletter", hash: "#/newsletter" },
  { id: "automationen", label: "Automationen", hash: "#/automationen" },
  { id: "werbung", label: "Werbung", hash: "#/werbung" },
  { id: "karte", label: "Karte", hash: "#/karte" },
];

const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const isTime = (v: unknown): v is string => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const strList = (v: unknown, max: number, len: number) =>
  Array.isArray(v)
    ? [...new Set(v.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean).map((x) => x.slice(0, len)))].slice(0, max)
    : [];

export function normalizeUserPrefs(input: unknown): UserPrefs {
  const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const d = DEFAULT_USER_PREFS;
  const km = typeof o.leadMaxKm === "number" && Number.isFinite(o.leadMaxKm) && o.leadMaxKm > 0 ? Math.min(1000, Math.round(o.leadMaxKm)) : null;
  const hour = typeof o.digestHour === "number" && Number.isInteger(o.digestHour) ? Math.min(11, Math.max(5, o.digestHour)) : d.digestHour;
  let awayFrom = isDate(o.awayFrom) ? o.awayFrom : null;
  let awayUntil = isDate(o.awayUntil) ? o.awayUntil : null;
  if (awayFrom && !awayUntil) awayUntil = awayFrom;
  if (!awayFrom && awayUntil) awayFrom = awayUntil;
  if (awayFrom && awayUntil && awayFrom > awayUntil) [awayFrom, awayUntil] = [awayUntil, awayFrom];
  const deputy = typeof o.deputy === "string" && /^[^\s@]+@[^\s@]+$/.test(o.deputy.trim()) ? o.deputy.trim().toLowerCase() : null;
  const startPage = START_PAGES.some((p) => p.id === o.startPage) ? (o.startPage as StartPage) : d.startPage;
  return {
    waAssignedMail: bool(o.waAssignedMail, d.waAssignedMail),
    waMessageMail: bool(o.waMessageMail, d.waMessageMail),
    leadMail: bool(o.leadMail, d.leadMail),
    leadInterests: strList(o.leadInterests, 30, 60),
    leadSources: strList(o.leadSources, 10, 30).filter((s) => (LEAD_SOURCES_FOR_PREFS as readonly string[]).includes(s)),
    leadMaxKm: km,
    hotMail: bool(o.hotMail, d.hotMail),
    npsMail: bool(o.npsMail, d.npsMail),
    newsletterMail: bool(o.newsletterMail, d.newsletterMail),
    alertMail: bool(o.alertMail, d.alertMail),
    digest: o.digest === "daily" || o.digest === "weekdays" ? o.digest : "off",
    digestHour: hour,
    awayFrom,
    awayUntil,
    deputy,
    quietEnabled: bool(o.quietEnabled, d.quietEnabled),
    quietStart: isTime(o.quietStart) ? o.quietStart : d.quietStart,
    quietEnd: isTime(o.quietEnd) ? o.quietEnd : d.quietEnd,
    quietWeekends: bool(o.quietWeekends, d.quietWeekends),
    waSignature: typeof o.waSignature === "string" ? o.waSignature.replace(/\s+/g, " ").trim().slice(0, MAX_SIGNATURE_LENGTH) : "",
    waSignatureAuto: bool(o.waSignatureAuto, d.waSignatureAuto),
    waQuickReplies: strList(o.waQuickReplies, MAX_QUICK_REPLIES, MAX_QUICK_REPLY_LENGTH),
    waStartFilter: o.waStartFilter === "mine" ? "mine" : "open",
    startPage,
  };
}

/** Datum, Wochentag (0 = So) und Minuten seit Mitternacht in Berliner Zeit. */
export function berlinClock(d: Date): { date: string; weekday: number; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Berlin",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return { date: `${get("year")}-${get("month")}-${get("day")}`, weekday, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

export function isAway(p: UserPrefs, now: Date): boolean {
  if (!p.awayFrom || !p.awayUntil) return false;
  const { date } = berlinClock(now);
  return date >= p.awayFrom && date <= p.awayUntil;
}

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** Ruhezeit gerade aktiv? (Zeitraum über Mitternacht erlaubt, z. B. 18:00–07:00.) */
export function isQuiet(p: UserPrefs, now: Date): boolean {
  if (!p.quietEnabled) return false;
  const { weekday, minutes } = berlinClock(now);
  if (p.quietWeekends && (weekday === 0 || weekday === 6)) return true;
  const s = toMin(p.quietStart);
  const e = toMin(p.quietEnd);
  if (s === e) return false;
  return s < e ? minutes >= s && minutes < e : minutes >= s || minutes < e;
}

/** Unterschrift an einen WhatsApp-Text hängen (nicht doppelt). */
export function withWaSignature(text: string, signature: string): string {
  const sig = signature.trim();
  if (!sig) return text;
  const line = `– ${sig}`;
  return text.trimEnd().endsWith(line) ? text : `${text.trimEnd()}\n\n${line}`;
}
