/**
 * Versandzeit-Empfehlung (Wunsch des Nutzers 2026-12-16).
 *
 * Grundlage ist die Zeitkarte der Auswertung: echte Öffnungen und Klicks je Wochentag × Stunde (deutsche Zeit,
 * letzte 180 Tage). Bewertet werden 3-Stunden-Fenster zwischen 6 und 21 Uhr; ein Klick zählt dreifach (verlässlicher
 * als Öffnungen). Die Empfehlung ist der Beginn des besten Fensters – die Mails kommen dann zur aktivsten Zeit an.
 *
 * Verzerrung: Viele reagieren direkt nach dem Versand. Wurde bisher fast immer zur gleichen Zeit versendet, spiegelt
 * die Empfehlung vor allem diese Zeit wider → `biased` (Hinweis: einmal eine andere Zeit ausprobieren).
 */

export const SEND_TIME_WINDOW_HOURS = 3;
export const SEND_TIME_FIRST_HOUR = 6;
export const SEND_TIME_LAST_START = 19; // Fenster 19–22 Uhr ist das späteste
export const SEND_TIME_CLICK_WEIGHT = 3;
/** Mindestens so viele gewichtete Reaktionen und versendete Newsletter für eine eigene Empfehlung. */
export const SEND_TIME_MIN_SCORE = 100;
export const SEND_TIME_MIN_CAMPAIGNS = 3;

export const WEEKDAY_LONG = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"] as const;
export const WEEKDAY_SHORT = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"] as const;

export interface SendSlot {
  /** 0 = Montag … 6 = Sonntag */
  weekday: number;
  /** Beginn des Fensters (Stunde, deutsche Zeit) */
  hour: number;
  /** Anteil an allen gewichteten Reaktionen im erlaubten Zeitraum (0–1) */
  share: number;
  score: number;
}

export interface SendTimeRecommendation {
  /** own = aus eigenen Daten; general = allgemeiner Erfahrungswert (zu wenig Daten) */
  basis: "own" | "general";
  slots: SendSlot[];
  /** Gewichtete Reaktionen insgesamt (Öffnungen + 3 × Klicks) */
  score: number;
  opens: number;
  clicks: number;
  campaigns: number;
  /** Mehr als 60 % der bisherigen Newsletter gingen im selben Wochentag+3-Stunden-Fenster raus. */
  biased: boolean;
  /** Häufigste bisherige Versandzeit (falls biased) */
  usualSlot: { weekday: number; hour: number } | null;
}

/** Allgemeiner Erfahrungswert für Endkunden-Newsletter, solange eigene Daten fehlen. */
export const GENERAL_SEND_SLOTS: SendSlot[] = [
  { weekday: 1, hour: 9, share: 0, score: 0 },
  { weekday: 3, hour: 9, share: 0, score: 0 },
  { weekday: 6, hour: 10, share: 0, score: 0 },
];

/**
 * @param opens  [Wochentag 0=Mo..6][Stunde 0..23]
 * @param clicks [Wochentag 0=Mo..6][Stunde 0..23]
 * @param sendSlots Versandzeitpunkte der bisherigen Newsletter (Wochentag, Stunde; deutsche Zeit)
 */
export function recommendSendTime(opens: number[][], clicks: number[][], sendSlots: { weekday: number; hour: number }[]): SendTimeRecommendation {
  const weight = (d: number, h: number) => (opens[d]?.[h] ?? 0) + SEND_TIME_CLICK_WEIGHT * (clicks[d]?.[h] ?? 0);
  let totalOpens = 0;
  let totalClicks = 0;
  let total = 0;
  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) {
      totalOpens += opens[d]?.[h] ?? 0;
      totalClicks += clicks[d]?.[h] ?? 0;
      if (h >= SEND_TIME_FIRST_HOUR && h < SEND_TIME_LAST_START + SEND_TIME_WINDOW_HOURS) total += weight(d, h);
    }
  }

  const candidates: SendSlot[] = [];
  for (let d = 0; d < 7; d++) {
    for (let h = SEND_TIME_FIRST_HOUR; h <= SEND_TIME_LAST_START; h++) {
      let score = 0;
      for (let k = 0; k < SEND_TIME_WINDOW_HOURS; k++) score += weight(d, h + k);
      if (score > 0) candidates.push({ weekday: d, hour: h, score, share: total ? score / total : 0 });
    }
  }
  // Gleichstand: das Fenster, das bei der Aktivität beginnt (nicht Stunden davor).
  candidates.sort((a, b) => b.score - a.score || weight(b.weekday, b.hour) - weight(a.weekday, a.hour) || a.weekday - b.weekday || a.hour - b.hour);
  // Bis zu drei Vorschläge, die sich nicht überschneiden (gleicher Tag: mindestens ein Fenster Abstand).
  const slots: SendSlot[] = [];
  for (const c of candidates) {
    if (slots.some((s) => s.weekday === c.weekday && Math.abs(s.hour - c.hour) < SEND_TIME_WINDOW_HOURS)) continue;
    slots.push(c);
    if (slots.length === 3) break;
  }

  // Bisherige Versandzeiten: in 3-Stunden-Fenster gruppiert.
  const counts = new Map<string, { weekday: number; hour: number; n: number }>();
  for (const s of sendSlots) {
    const hour = Math.floor(s.hour / SEND_TIME_WINDOW_HOURS) * SEND_TIME_WINDOW_HOURS;
    const key = `${s.weekday}:${hour}`;
    const e = counts.get(key) ?? { weekday: s.weekday, hour, n: 0 };
    e.n++;
    counts.set(key, e);
  }
  const top = [...counts.values()].sort((a, b) => b.n - a.n)[0] ?? null;
  const biased = !!top && sendSlots.length >= 2 && top.n / sendSlots.length > 0.6;

  const enough = total >= SEND_TIME_MIN_SCORE && sendSlots.length >= SEND_TIME_MIN_CAMPAIGNS && slots.length > 0;
  return {
    basis: enough ? "own" : "general",
    slots: enough ? slots : GENERAL_SEND_SLOTS,
    score: total,
    opens: totalOpens,
    clicks: totalClicks,
    campaigns: sendSlots.length,
    biased,
    usualSlot: biased && top ? { weekday: top.weekday, hour: top.hour } : null,
  };
}

/** „Dienstag, 9–12 Uhr“ */
export function describeSlot(s: { weekday: number; hour: number }, long = true): string {
  return `${(long ? WEEKDAY_LONG : WEEKDAY_SHORT)[s.weekday]}, ${s.hour}–${s.hour + SEND_TIME_WINDOW_HOURS} Uhr`;
}

/**
 * Nächster Termin für ein Fenster (Wochentag + Stunde, volle Stunde), mindestens `minLeadMinutes` in der Zukunft.
 * Arbeitet mit der Ortszeit von `now` (Browser) – das Team sitzt in Deutschland.
 */
export function nextSlotDate(s: { weekday: number; hour: number }, now: Date, minLeadMinutes = 30): Date {
  for (let add = 0; add <= 7; add++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + add, s.hour, 0, 0, 0);
    const wd = (d.getDay() + 6) % 7;
    if (wd === s.weekday && d.getTime() - now.getTime() >= minLeadMinutes * 60_000) return d;
  }
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7, s.hour, 0, 0, 0);
}
