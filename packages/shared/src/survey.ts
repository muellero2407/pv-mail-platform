/**
 * Zufriedenheitsumfrage (NPS, 0–10): Baustein „Zufriedenheit“ in Newsletter-/Automations-Mails,
 * Antwortseite im Public-Worker (/f/umfrage/<token>), Auswertung und Auslöser „Umfrage beantwortet“.
 * Umfrage-Mails gelten als Werbung → nur an Abonnenten bzw. gekennzeichnete Bestandskunden.
 */

export type NpsCategory = "promoter" | "passive" | "detractor";
export const NPS_CATEGORIES: NpsCategory[] = ["promoter", "passive", "detractor"];
export const NPS_CATEGORY_LABEL: Record<NpsCategory, string> = {
  promoter: "Begeistert (9–10)",
  passive: "Zufrieden (7–8)",
  detractor: "Kritisch (0–6)",
};
export const isNpsCategory = (v: unknown): v is NpsCategory => typeof v === "string" && (NPS_CATEGORIES as string[]).includes(v);

export function npsCategory(score: number): NpsCategory {
  return score >= 9 ? "promoter" : score >= 7 ? "passive" : "detractor";
}

/** NPS = Anteil Begeisterte − Anteil Kritische, −100 … +100 (gerundet); null ohne Antworten. */
export function npsValue(c: { promoter: number; passive: number; detractor: number }): number | null {
  const n = c.promoter + c.passive + c.detractor;
  return n ? Math.round(((c.promoter - c.detractor) / n) * 100) : null;
}

/** Platzhalter für den persönlichen Umfrage-Link; setzt der Versand je Nachricht (wie der Abmeldelink). */
export const SURVEY_PLACEHOLDER = "{{survey_url}}";
export const SURVEY_COMMENT_MAX = 2000;

export interface SurveySettings {
  /** Link zum Schreiben einer Google-Bewertung (aus dem Google-Unternehmensprofil), leer = keine Bitte. */
  reviewUrl: string;
  /** Dankestext je Gruppe auf der Antwortseite. */
  thanksPromoter: string;
  thanksPassive: string;
  thanksDetractor: string;
}

export const DEFAULT_SURVEY_SETTINGS: SurveySettings = {
  reviewUrl: "",
  thanksPromoter: "Das freut uns sehr – vielen Dank für Ihr Vertrauen!",
  thanksPassive: "Vielen Dank! Was können wir noch besser machen? Schreiben Sie es uns gern unten.",
  thanksDetractor: "Danke für Ihre ehrliche Rückmeldung. Das tut uns leid – wir melden uns bei Ihnen, um es besser zu machen.",
};

const text = (v: unknown, def: string, max: number) => (typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : def);

export function normalizeSurveySettings(raw: unknown): SurveySettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  let reviewUrl = "";
  if (typeof r.reviewUrl === "string" && r.reviewUrl.trim()) {
    try {
      const u = new URL(r.reviewUrl.trim());
      if (u.protocol === "https:") reviewUrl = u.toString().slice(0, 500);
    } catch {
      /* ungültig → leer */
    }
  }
  return {
    reviewUrl,
    thanksPromoter: text(r.thanksPromoter, DEFAULT_SURVEY_SETTINGS.thanksPromoter, 300),
    thanksPassive: text(r.thanksPassive, DEFAULT_SURVEY_SETTINGS.thanksPassive, 300),
    thanksDetractor: text(r.thanksDetractor, DEFAULT_SURVEY_SETTINGS.thanksDetractor, 300),
  };
}

export const DEFAULT_NPS_QUESTION = "Wie wahrscheinlich ist es, dass Sie uns Freunden oder Bekannten weiterempfehlen?";
