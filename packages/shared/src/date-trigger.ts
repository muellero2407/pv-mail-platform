/**
 * Auslöser „Stichtag“: ein Datum am Kontakt (Ende der EEG-Vergütung, Inbetriebnahme, Geburtstag, eigenes Datumsfeld)
 * plus Abstand (X Tage/Wochen/Monate/Jahre davor/danach), einmalig oder jährlich.
 *
 * Gerechnet wird rückwärts: Für den heutigen Tag wird bestimmt, welche Kontakt-Daten heute „fällig“ sind
 * (sourceDatesFor), damit die Abfrage nur passende Daten liest. Alle Daten als JJJJ-MM-TT (deutscher Kalendertag).
 */
import { isCustomFieldRef, type CustomFieldRef } from "./custom-fields.js";

export type DateSource = "eeg_end" | "plant_commissioned" | "birth_date" | CustomFieldRef;
export type DateUnit = "days" | "weeks" | "months" | "years";

export interface DateTriggerConfig {
  source: DateSource;
  /** 0 = am Tag selbst. */
  amount: number;
  unit: DateUnit;
  direction: "before" | "after";
  /** einmalig je Datum oder jedes Jahr (Jahrestag). Ende der EEG-Vergütung: immer einmalig. */
  repeat: "once" | "yearly";
}

export const DATE_SOURCE_LABEL: Record<Exclude<DateSource, CustomFieldRef>, string> = {
  eeg_end: "Ende der EEG-Vergütung",
  plant_commissioned: "Inbetriebnahme der PV-Anlage",
  birth_date: "Geburtstag",
};

export const DATE_SOURCE_HINT: Record<Exclude<DateSource, CustomFieldRef>, string> = {
  eeg_end: "31.12. des Inbetriebnahmejahres + 20 Jahre (wie im EEG). Nur Kontakte mit zugeordneter PV-Anlage (Registrierungsbestätigung oder Marktstammdatenregister).",
  plant_commissioned: "Inbetriebnahme der PV-Anlage aus Registrierungsbestätigung bzw. Marktstammdatenregister.",
  birth_date: "Geburtsdatum aus Photovate bzw. HubSpot-Import.",
};

export const DATE_UNIT_LABEL: Record<DateUnit, [string, string]> = {
  days: ["Tag", "Tage"],
  weeks: ["Woche", "Wochen"],
  months: ["Monat", "Monate"],
  years: ["Jahr", "Jahre"],
};

export const DATE_LIMITS = { days: 3650, weeks: 520, months: 240, years: 40 } as const;

export const DEFAULT_DATE_TRIGGER: DateTriggerConfig = { source: "eeg_end", amount: 12, unit: "months", direction: "before", repeat: "once" };

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isIsoDate = (s: unknown): s is string => typeof s === "string" && ISO_RE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

export function normalizeDateTrigger(raw: unknown): DateTriggerConfig {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_DATE_TRIGGER };
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const source: DateSource =
    r.source === "eeg_end" || r.source === "plant_commissioned" || r.source === "birth_date"
      ? r.source
      : typeof r.source === "string" && isCustomFieldRef(r.source) && /^cf:[0-9A-HJKMNP-TV-Z]{26}$/.test(r.source)
        ? r.source
        : DEFAULT_DATE_TRIGGER.source;
  const unit: DateUnit = r.unit === "days" || r.unit === "weeks" || r.unit === "years" ? r.unit : r.unit === "months" ? "months" : "days";
  let amount = Math.round(Number(r.amount));
  if (!Number.isFinite(amount) || amount < 0) amount = 0;
  amount = Math.min(amount, DATE_LIMITS[unit]);
  const direction = r.direction === "after" ? "after" : "before";
  // EEG-Ende gibt es nur einmal; „jährlich“ ergibt dort keinen Sinn.
  const repeat = source !== "eeg_end" && r.repeat === "yearly" ? "yearly" : "once";
  return { source, amount, unit, direction, repeat };
}

const pad = (n: number, l = 2) => String(n).padStart(l, "0");
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m: 1–12
export const isLeapYear = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

function parts(d: string): [number, number, number] {
  return [Number(d.slice(0, 4)), Number(d.slice(5, 7)), Number(d.slice(8, 10))];
}
const fmt = (y: number, m: number, d: number) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;

export function addDays(date: string, n: number): string {
  const t = Date.parse(`${date}T00:00:00Z`) + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** Monate addieren; der Tag wird auf das Monatsende gekürzt (31.01. + 1 Monat = 28./29.02.). */
export function addMonths(date: string, n: number): string {
  const [y, m, d] = parts(date);
  const idx = y * 12 + (m - 1) + n;
  const ny = Math.floor(idx / 12);
  const nm = (idx % 12) + 1;
  return fmt(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

/** Abstand anwenden (sign +1 = danach, −1 = davor). */
export function shiftDate(date: string, amount: number, unit: DateUnit, sign: 1 | -1): string {
  if (!amount) return date;
  if (unit === "days") return addDays(date, sign * amount);
  if (unit === "weeks") return addDays(date, sign * amount * 7);
  return addMonths(date, sign * amount * (unit === "years" ? 12 : 1));
}

/** Tag, an dem der Auslöser für ein Kontakt-Datum feuert. */
export function triggerDayFor(sourceDate: string, cfg: Pick<DateTriggerConfig, "amount" | "unit" | "direction">): string {
  return shiftDate(sourceDate, cfg.amount, cfg.unit, cfg.direction === "after" ? 1 : -1);
}

/**
 * Alle Kontakt-Daten D, für die der Auslöser HEUTE feuert (triggerDayFor(D) = today).
 * Bei Monaten/Jahren können wegen der Kürzung aufs Monatsende mehrere Tage auf denselben Tag fallen.
 */
export function sourceDatesFor(today: string, cfg: Pick<DateTriggerConfig, "amount" | "unit" | "direction">): string[] {
  const back = shiftDate(today, cfg.amount, cfg.unit, cfg.direction === "after" ? -1 : 1);
  const out: string[] = [];
  for (let i = -3; i <= 3; i++) {
    const d = addDays(back, i);
    if (triggerDayFor(d, cfg) === today) out.push(d);
  }
  return out;
}

/** Monat-Tag-Schlüssel („MM-TT“) für jährliche Auslöser; 29.02. feiert in Nicht-Schaltjahren am 28.02. */
export function monthDayKeys(dates: string[]): string[] {
  const out = new Set<string>();
  for (const d of dates) {
    out.add(d.slice(5));
    if (d.slice(5) === "02-28" && !isLeapYear(Number(d.slice(0, 4)))) out.add("02-29");
  }
  return [...out];
}

/** Ende der EEG-Vergütung: 31.12. des Inbetriebnahmejahres + 20 Jahre. */
export function eegEndDate(commissioned: string): string | null {
  const y = Number(commissioned.slice(0, 4));
  return Number.isInteger(y) && y > 1900 ? `${y + 20}-12-31` : null;
}

/**
 * Nächster Auslöse-Tag ab `from` (einschließlich) für ein Kontakt-Datum, oder null (einmalig und schon vorbei).
 * Jährlich: frühestens am ersten Jahrestag (ein Jahr nach dem Datum).
 */
export function nextTriggerDay(sourceDate: string, cfg: DateTriggerConfig, from: string): { day: string; years: number | null } | null {
  if (cfg.repeat === "once") {
    const day = triggerDayFor(sourceDate, cfg);
    return day >= from ? { day, years: null } : null;
  }
  const [sy] = parts(sourceDate);
  // Abstand höchstens 40 Jahre → ab (Jahr von „from“ − 41) suchen.
  const startYear = Math.max(sy + 1, Number(from.slice(0, 4)) - 41);
  for (let y = startYear; y < startYear + 100; y++) {
    const md = sourceDate.slice(5);
    const occ = md === "02-29" && !isLeapYear(y) ? `${pad(y, 4)}-02-28` : `${pad(y, 4)}-${md}`;
    const day = triggerDayFor(occ, cfg);
    if (day >= from) return { day, years: y - sy };
  }
  return null;
}

const unitText = (n: number, u: DateUnit) => `${n} ${DATE_UNIT_LABEL[u][n === 1 ? 0 : 1]}`;

/** „12 Monate vor Ende der EEG-Vergütung (einmalig)“ */
export function describeDateTrigger(cfg: DateTriggerConfig, sourceLabel?: string): string {
  const label = sourceLabel ?? (isCustomFieldRef(cfg.source) ? "eigenem Datumsfeld" : DATE_SOURCE_LABEL[cfg.source]);
  const when = cfg.amount ? `${unitText(cfg.amount, cfg.unit)} ${cfg.direction === "after" ? "nach" : "vor"}` : "am Tag";
  const of = cfg.amount ? label : `„${label}“`;
  return `${when} ${of}${cfg.repeat === "yearly" ? " (jedes Jahr)" : " (einmalig)"}`;
}
