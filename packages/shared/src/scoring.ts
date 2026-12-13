/**
 * Lead-Scoring: Punkte für Aktionen eines Kontakts (Anfrage, echte Klicks, Interessen, Anmeldung …).
 * Gezählt werden nur Aktionen der letzten `windowDays` Tage – ältere Punkte verfallen von selbst.
 * Stufen: kalt (< warm), warm (≥ warm), heiß (≥ hot). Gemeinsame Typen und Prüfung für API und Admin.
 */

export const SCORE_RULES = ["lead", "subscribed", "click", "interest", "open", "unsubscribed"] as const;
export type ScoreRule = (typeof SCORE_RULES)[number];

export const SCORE_RULE_LABEL: Record<ScoreRule, { label: string; hint: string }> = {
  lead: { label: "Anfrage gestellt", hint: "je Anfrage (Website, Google, Meta), ohne Test-Leads" },
  subscribed: { label: "Newsletter-Anmeldung bestätigt", hint: "Double-Opt-in über das Formular (keine Importe)" },
  click: { label: "Klick in einer E-Mail", hint: "je E-Mail einmal, nur echte Klicks (ohne Virenscanner)" },
  interest: { label: "Klick auf ein Interesse", hint: "zusätzlich, je E-Mail und Interesse einmal" },
  open: { label: "E-Mail geöffnet", hint: "je E-Mail einmal; nur Richtwert (Apple Mail, Bildersperren)" },
  unsubscribed: { label: "Vom Newsletter abgemeldet", hint: "Abzug" },
};

export type ScoreLevel = "cold" | "warm" | "hot";
export const SCORE_LEVELS: ScoreLevel[] = ["hot", "warm", "cold"];
export const SCORE_LEVEL_LABEL: Record<ScoreLevel, string> = { hot: "heiß", warm: "warm", cold: "kalt" };

export interface ScoringSettings {
  enabled: boolean;
  points: Record<ScoreRule, number>;
  /** Punkte zählen so viele Tage, danach verfallen sie. */
  windowDays: number;
  warm: number;
  hot: number;
  /** Kontakte mit Projekt in Photovate lösen „heiß“ nicht aus (sind schon beim Vertrieb). */
  skipWithDeal: boolean;
}

export const SCORE_LIMITS = { points: 100, windowMin: 7, windowMax: 365, thresholdMax: 1000 } as const;

export const DEFAULT_SCORING: ScoringSettings = {
  enabled: false,
  points: { lead: 30, subscribed: 10, click: 5, interest: 10, open: 1, unsubscribed: -20 },
  windowDays: 90,
  warm: 15,
  hot: 40,
  skipWithDeal: true,
};

const int = (v: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

/** Prüft Einstellungen; fehlende/ungültige Werte → Standard. warm < hot wird erzwungen. */
export function normalizeScoring(raw: unknown): ScoringSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const p = (r.points && typeof r.points === "object" ? r.points : {}) as Record<string, unknown>;
  const points = {} as Record<ScoreRule, number>;
  for (const k of SCORE_RULES) points[k] = int(p[k], -SCORE_LIMITS.points, SCORE_LIMITS.points, DEFAULT_SCORING.points[k]);
  const hot = int(r.hot, 2, SCORE_LIMITS.thresholdMax, DEFAULT_SCORING.hot);
  const warm = Math.min(int(r.warm, 1, SCORE_LIMITS.thresholdMax, DEFAULT_SCORING.warm), hot - 1);
  return {
    enabled: r.enabled === true,
    points,
    windowDays: int(r.windowDays, SCORE_LIMITS.windowMin, SCORE_LIMITS.windowMax, DEFAULT_SCORING.windowDays),
    warm,
    hot,
    skipWithDeal: r.skipWithDeal !== false,
  };
}

/** Punktzahl aus Anzahl je Regel (nie unter 0). */
export function computeScore(counts: Partial<Record<ScoreRule, number>>, s: Pick<ScoringSettings, "points">): number {
  let total = 0;
  for (const k of SCORE_RULES) total += (counts[k] ?? 0) * s.points[k];
  return Math.max(0, total);
}

export function scoreLevel(score: number, s: Pick<ScoringSettings, "warm" | "hot">): ScoreLevel {
  return score >= s.hot ? "hot" : score >= s.warm ? "warm" : "cold";
}
