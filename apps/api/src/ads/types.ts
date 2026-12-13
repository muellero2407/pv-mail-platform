/** Werbe-Cockpit (Phase 6a): plattformneutrale Tageswerte je Kampagne. */
export type AdPlatform = "google_ads" | "meta";

export const AD_PLATFORM_LABEL: Record<AdPlatform, string> = { google_ads: "Google Ads", meta: "Meta (Facebook/Instagram)" };

export interface AdAccountInfo {
  name: string | null;
  currency: string | null;
  timezone: string | null;
  status: string | null;
}

export interface AdStatRow {
  campaignId: string;
  campaignName: string | null;
  campaignStatus: string | null;
  date: string; // YYYY-MM-DD in der Zeitzone des Werbekontos
  impressions: number;
  clicks: number;
  costMicros: number;
  conversions: number;
  conversionsValue: number;
  leads: number;
  reach: number | null;
  raw: Record<string, unknown>;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Fehler eines Werbe-Anbieters (Text ohne Zugangsschlüssel). */
export class AdsApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** int64/Zahl tolerant lesen (JSON liefert große Zahlen teils als Text). */
export function num(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : 0;
  return Number.isFinite(n) ? n : 0;
}

export function cleanError(s: unknown, max = 300): string {
  return (typeof s === "string" ? s : "Unbekannter Fehler").replace(/access_token=[^&\s]+/g, "access_token=***").slice(0, max);
}
