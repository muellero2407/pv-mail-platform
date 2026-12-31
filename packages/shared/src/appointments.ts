/**
 * Terminbestätigungen aus dem Photovate-Kalender (Tabelle appointments, nur lesend).
 * Nichts geht automatisch raus: Jede Nachricht erscheint im Cockpit zur Freigabe (Wunsch des Nutzers 2026-12-31).
 */
import type { WaTemplateDraft } from "./wa-consent.js";

export const APPT_KINDS = ["new", "move", "cancel", "remind"] as const;
export type ApptKind = (typeof APPT_KINDS)[number];

export const APPT_KIND_LABEL: Record<ApptKind, string> = {
  new: "Neuer Termin",
  move: "Verschoben",
  cancel: "Abgesagt",
  remind: "Erinnerung",
};

export interface ApptText {
  subject: string;
  body: string;
}

export interface AppointmentSettings {
  enabled: boolean;
  /** Photovate-Terminarten (appointment_types.id), für die Vorschläge entstehen */
  typeIds: string[];
  kinds: { move: boolean; cancel: boolean; remind: boolean };
  /** Eigene Texte je Terminart und Anlass (fehlt = Vorschlag) */
  texts: Record<string, Partial<Record<ApptKind, ApptText>>>;
  /** WhatsApp-Vorlage je Anlass (Name), für Kunden ohne offenes 24-Stunden-Fenster */
  waTemplates: Partial<Record<ApptKind, string>>;
}

export const DEFAULT_APPT_SETTINGS: AppointmentSettings = {
  enabled: false,
  typeIds: [],
  kinds: { move: true, cancel: true, remind: true },
  texts: {},
  waTemplates: {},
};

/** Erinnerung am Vortag erscheint ab dieser Stunde (deutsche Zeit). */
export const APPT_REMIND_HOUR = 8;
export const APPT_TEXT_LIMITS = { subject: 150, body: 3000 };

/** Platzhalter der Terminnachrichten (zusätzlich zu den Kontakt-Platzhaltern wie {{briefanrede}}). */
export const APPT_PLACEHOLDERS: { key: string; label: string; example: string }[] = [
  { key: "termin_art", label: "Terminart", example: "Besichtigungstermin" },
  { key: "termin_tag", label: "Wochentag", example: "Montag" },
  { key: "termin_datum", label: "Datum", example: "11.01.2027" },
  { key: "termin_zeit", label: "Uhrzeit", example: "10:00 Uhr" },
  { key: "termin_ende", label: "Ende", example: "11:00 Uhr" },
  { key: "termin_ort", label: "Ort", example: "Musterstraße 4, 97631 Bad Königshofen" },
  { key: "alter_termin", label: "Bisheriger Termin (bei Verschiebung)", example: "Freitag, 08.01.2027, 09:00 Uhr" },
  { key: "projekt_nr", label: "Projekt-/Auftragsnummer", example: "P-2412" },
  { key: "absender", label: "Ihr Name (wer freigibt)", example: "Max Beispiel" },
];

const SIGN = "\n\nViele Grüße\n{{absender}}\nMüller systems GmbH";

function textsFor(what: string, intro: string, hint: string): Record<ApptKind, ApptText> {
  return {
    new: {
      subject: `Ihr ${what} am {{termin_datum}}`,
      body: `{{briefanrede}},\n\n${intro}\n\n📅 {{termin_tag}}, {{termin_datum}}\n🕘 {{termin_zeit}}\n📍 {{termin_ort|bei Ihnen vor Ort}}\n\n${hint}Falls der Termin nicht passt, antworten Sie einfach auf diese Nachricht.${SIGN}`,
    },
    move: {
      subject: `Neuer Termin: Ihr ${what}`,
      body: `{{briefanrede}},\n\nIhr ${what} hat sich geändert. Neu:\n\n📅 {{termin_tag}}, {{termin_datum}}\n🕘 {{termin_zeit}}\n📍 {{termin_ort|bei Ihnen vor Ort}}\n\n(bisher: {{alter_termin}})\n\nFalls das nicht passt, melden Sie sich gerne.${SIGN}`,
    },
    cancel: {
      subject: `Ihr ${what} am {{termin_datum}} entfällt`,
      body: `{{briefanrede}},\n\nleider müssen wir den ${what} am {{termin_datum}} um {{termin_zeit}} absagen. Wir melden uns in Kürze mit einem neuen Vorschlag.${SIGN}`,
    },
    remind: {
      subject: `Erinnerung: Ihr ${what} morgen`,
      body: `{{briefanrede}},\n\nkurze Erinnerung: Morgen, {{termin_tag}}, {{termin_datum}}, um {{termin_zeit}} ist Ihr ${what}.\n\nBis morgen!${SIGN.replace("\n\nViele Grüße", "")}`,
    },
  };
}

/** Vorschlagstexte nach Name der Terminart. */
export function defaultApptTexts(typeName: string): Record<ApptKind, ApptText> {
  if (/angebot/i.test(typeName))
    return textsFor(
      "Termin zur Angebotsbesprechung",
      "wir bestätigen den Termin für die Besprechung Ihres Angebots:",
      "Notieren Sie sich gerne vorab Ihre Fragen – wir nehmen uns Zeit dafür.\n\n",
    );
  if (/besichtig/i.test(typeName))
    return textsFor(
      "Besichtigungstermin",
      "vielen Dank für Ihr Interesse. Wir bestätigen Ihren Besichtigungstermin:",
      "Wir schauen uns Dach, Zählerschrank und Ihre Wünsche vor Ort an. Bitte halten Sie, wenn möglich, eine aktuelle Stromrechnung bereit.\n\n",
    );
  return textsFor("Termin", "wir bestätigen Ihren Termin:", "");
}

export function apptText(s: AppointmentSettings, typeId: string, typeName: string, kind: ApptKind): ApptText {
  return s.texts[typeId]?.[kind] ?? defaultApptTexts(typeName)[kind];
}

export function normalizeApptText(raw: unknown): ApptText | { error: string } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const subject = typeof r.subject === "string" ? r.subject.replace(/\s+/g, " ").trim() : "";
  const body = typeof r.body === "string" ? r.body.replace(/\r\n?/g, "\n").trim() : "";
  if (!subject) return { error: "subject_required" };
  if (subject.length > APPT_TEXT_LIMITS.subject) return { error: "subject_too_long" };
  if (!body) return { error: "body_required" };
  if (body.length > APPT_TEXT_LIMITS.body) return { error: "body_too_long" };
  return { subject, body };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TPL_NAME = /^[a-z0-9_]{1,512}$/;

export function normalizeAppointmentSettings(raw: unknown): AppointmentSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const k = (r.kinds && typeof r.kinds === "object" ? r.kinds : {}) as Record<string, unknown>;
  const typeIds = Array.isArray(r.typeIds) ? [...new Set(r.typeIds.filter((x): x is string => typeof x === "string" && UUID.test(x)))].slice(0, 30) : [];
  const texts: AppointmentSettings["texts"] = {};
  if (r.texts && typeof r.texts === "object") {
    for (const [id, v] of Object.entries(r.texts as Record<string, unknown>)) {
      if (!UUID.test(id) || !v || typeof v !== "object") continue;
      const per: Partial<Record<ApptKind, ApptText>> = {};
      for (const kind of APPT_KINDS) {
        const t = normalizeApptText((v as Record<string, unknown>)[kind]);
        if (!("error" in t)) per[kind] = t;
      }
      if (Object.keys(per).length) texts[id] = per;
    }
  }
  const waTemplates: AppointmentSettings["waTemplates"] = {};
  if (r.waTemplates && typeof r.waTemplates === "object") {
    for (const kind of APPT_KINDS) {
      const n = (r.waTemplates as Record<string, unknown>)[kind];
      if (typeof n === "string" && TPL_NAME.test(n)) waTemplates[kind] = n;
    }
  }
  return {
    enabled: r.enabled === true,
    typeIds,
    kinds: { move: k.move !== false, cancel: k.cancel !== false, remind: k.remind !== false },
    texts,
    waTemplates,
  };
}

const DAY = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];

function berlin(iso: string): { date: string; day: string; time: string } {
  const d = new Date(iso);
  const p = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Berlin",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(g("weekday"));
  return { date: `${g("day")}.${g("month")}.${g("year")}`, day: DAY[wd] ?? "", time: `${g("hour")}:${g("minute")} Uhr` };
}

/** Kalendertag (JJJJ-MM-TT) in deutscher Zeit. */
export function berlinDay(iso: string): string {
  const b = berlin(iso).date;
  return `${b.slice(6, 10)}-${b.slice(3, 5)}-${b.slice(0, 2)}`;
}

export interface ApptForText {
  typeName: string;
  startAt: string;
  endAt: string | null;
  allDay: boolean;
  location: string | null;
  prevStartAt?: string | null;
  number: string | null;
}

/** Werte der Termin-Platzhalter (deutsche Zeit). Ganztägige Termine: „ganztägig“ statt Uhrzeit. */
export function apptValues(a: ApptForText, sender: string): Record<string, string> {
  const s = berlin(a.startAt);
  const e = a.endAt ? berlin(a.endAt) : null;
  const old = a.prevStartAt ? berlin(a.prevStartAt) : null;
  return {
    termin_art: a.typeName.trim(),
    termin_tag: s.day,
    termin_datum: s.date,
    termin_zeit: a.allDay ? "ganztägig" : s.time,
    termin_ende: a.allDay || !e ? "" : e.time,
    termin_ort: (a.location ?? "").replace(/\s*\n\s*/g, ", ").trim(),
    alter_termin: old ? `${old.day}, ${old.date}${a.allDay ? "" : `, ${old.time}`}` : "",
    projekt_nr: a.number ?? "",
    absender: sender,
  };
}

/** Ersetzt nur die Termin-Platzhalter ({{termin_datum}}, auch mit |Ersatz); andere bleiben für die Kontakt-Platzhalter stehen. */
export function fillApptPlaceholders(text: string, values: Record<string, string>, escape: (s: string) => string = (s) => s): string {
  return text.replace(/\{\{\s*([a-z_]+)\s*(?:\|([^}]*))?\}\}/g, (all, key: string, fb: string | undefined) => {
    if (!(key in values)) return all;
    const v = values[key]!.trim();
    return escape(v || (fb ?? "").trim());
  });
}

/** Vorschläge für WhatsApp-Vorlagen (Art „Dienstprogramm“), für Kunden ohne offenes 24-Stunden-Fenster. */
export const SUGGESTED_APPT_WA_TEMPLATES: (WaTemplateDraft & { title: string; kind: ApptKind })[] = [
  {
    title: "Terminbestätigung",
    kind: "new",
    name: "mc_termin_bestaetigung",
    category: "UTILITY",
    body: "Guten Tag {{name}},\n\nwir bestätigen Ihren Termin ({{termin_art}}):\n\n📅 {{termin_tag}}, {{termin_datum}}\n🕘 {{termin_zeit}}\n📍 {{termin_ort}}\n\nFalls der Termin nicht passt, antworten Sie einfach hier im Chat.",
    footer: "Müller systems GmbH",
    buttons: [],
    fallbacks: { name: "liebe Kundin, lieber Kunde" },
  },
  {
    title: "Termin verschoben",
    kind: "move",
    name: "mc_termin_verschoben",
    category: "UTILITY",
    body: "Guten Tag {{name}},\n\nIhr Termin ({{termin_art}}) hat sich geändert. Neu:\n\n📅 {{termin_tag}}, {{termin_datum}}\n🕘 {{termin_zeit}}\n\nFalls das nicht passt, antworten Sie einfach hier im Chat.",
    footer: "Müller systems GmbH",
    buttons: [],
    fallbacks: { name: "liebe Kundin, lieber Kunde" },
  },
  {
    title: "Termin abgesagt",
    kind: "cancel",
    name: "mc_termin_abgesagt",
    category: "UTILITY",
    body: "Guten Tag {{name}},\n\nleider müssen wir Ihren Termin ({{termin_art}}) am {{termin_datum}} absagen. Wir melden uns in Kürze mit einem neuen Vorschlag.",
    footer: "Müller systems GmbH",
    buttons: [],
    fallbacks: { name: "liebe Kundin, lieber Kunde" },
  },
  {
    title: "Terminerinnerung",
    kind: "remind",
    name: "mc_termin_erinnerung",
    category: "UTILITY",
    body: "Guten Tag {{name}},\n\nkurze Erinnerung an Ihren Termin ({{termin_art}}) morgen, {{termin_datum}}, um {{termin_zeit}}.\n\nBis morgen!",
    footer: "Müller systems GmbH",
    buttons: [],
    fallbacks: { name: "liebe Kundin, lieber Kunde" },
  },
];
