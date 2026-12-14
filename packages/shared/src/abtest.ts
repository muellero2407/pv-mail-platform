/**
 * A/B-Test für den Betreff eines Newsletters: Eine Testgruppe (z. B. 20 %) bekommt je zur Hälfte Betreff A bzw. B,
 * nach der Testdauer geht der bessere Betreff an alle übrigen Empfänger.
 */
export type AbMetric = "clicks" | "opens";

export interface AbConfig {
  subjectB: string;
  /** Eigener Vorschautext für B (leer = wie A). */
  preheaderB: string;
  /** Anteil der Testgruppe in Prozent (beide Varianten zusammen). */
  percent: number;
  /** Testdauer in Stunden. */
  hours: number;
  metric: AbMetric;
}

export interface AbVariantResult {
  sent: number;
  /** erreicht = zugestellt (Basis der Quote) */
  reached: number;
  opened: number;
  clicked: number;
}

export interface AbState {
  phase: "testing" | "decided";
  decideAt: string;
  winner?: "a" | "b";
  decidedAt?: string;
  decidedBy?: string;
  /** Ergebnis zum Entscheidungszeitpunkt. */
  result?: { a: AbVariantResult; b: AbVariantResult };
  reason?: string;
}

export const AB_LIMITS = { minPercent: 10, maxPercent: 50, minHours: 1, maxHours: 48, minRecipients: 100 } as const;
/** B gewinnt nur mit mindestens so vielen Prozentpunkten Vorsprung – sonst bleibt es bei A. */
export const AB_MIN_LEAD = 1;
export const AB_METRIC_LABEL: Record<AbMetric, string> = { clicks: "Klickrate", opens: "Öffnungsrate" };

export const DEFAULT_AB: AbConfig = { subjectB: "", preheaderB: "", percent: 20, hours: 4, metric: "clicks" };

const clamp = (n: unknown, min: number, max: number, def: number) => {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def;
};

/** Bereinigt die Einstellungen; null = kein A/B-Test. */
export function normalizeAbConfig(raw: unknown): AbConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const subjectB = typeof r.subjectB === "string" ? r.subjectB.replace(/\s+/g, " ").trim().slice(0, 300) : "";
  return {
    subjectB,
    preheaderB: typeof r.preheaderB === "string" ? r.preheaderB.replace(/\s+/g, " ").trim().slice(0, 300) : "",
    percent: clamp(r.percent, AB_LIMITS.minPercent, AB_LIMITS.maxPercent, DEFAULT_AB.percent),
    hours: clamp(r.hours, AB_LIMITS.minHours, AB_LIMITS.maxHours, DEFAULT_AB.hours),
    metric: r.metric === "opens" ? "opens" : "clicks",
  };
}

/** Größe der Testgruppen je Variante. */
export function abGroupSize(total: number, percent: number): number {
  return Math.max(1, Math.floor((total * percent) / 200));
}

export const abRate = (v: AbVariantResult, metric: AbMetric) => (v.reached ? (100 * (metric === "clicks" ? v.clicked : v.opened)) / v.reached : 0);

/** Gewinner: B nur bei mindestens AB_MIN_LEAD Prozentpunkten Vorsprung, sonst A. */
export function decideAbWinner(a: AbVariantResult, b: AbVariantResult, metric: AbMetric): { winner: "a" | "b"; reason: string } {
  const ra = abRate(a, metric);
  const rb = abRate(b, metric);
  const fmt = (x: number) => x.toLocaleString("de-DE", { maximumFractionDigits: 1 });
  if (rb - ra >= AB_MIN_LEAD) return { winner: "b", reason: `${AB_METRIC_LABEL[metric]} B ${fmt(rb)} % vor A ${fmt(ra)} %` };
  if (ra > rb) return { winner: "a", reason: `${AB_METRIC_LABEL[metric]} A ${fmt(ra)} % vor B ${fmt(rb)} %` };
  return { winner: "a", reason: `zu knapp (A ${fmt(ra)} %, B ${fmt(rb)} %) – es bleibt bei A` };
}
