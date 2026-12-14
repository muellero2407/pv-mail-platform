/**
 * Website-Besuche bekannter Kontakte (nur mit Cookie-Einwilligung auf der Website).
 * Die Website bindet /f/v.js als Opt-in-Code eines eigenen Borlabs-Dienstes ein.
 * Erfasst werden nur Besucher, die sich vorher zu erkennen gegeben haben
 * (Klick in einer unserer Mails oder Anfrageformular); anonyme Besucher nie.
 */
export interface WebVisitSettings {
  enabled: boolean;
  /** ID des Borlabs-Dienstes, dessen Einwilligung das Skript prüft. */
  serviceId: string;
  /** Besuche älter als so viele Tage werden gelöscht. */
  retentionDays: number;
}

export const DEFAULT_WEB_VISIT_SETTINGS: WebVisitSettings = { enabled: false, serviceId: "mc-besuche", retentionDays: 180 };

export const WEB_VISIT_LIMITS = { minRetentionDays: 30, maxRetentionDays: 730, sessionGapMinutes: 30, maxHitsPerDay: 300 } as const;

/** Name des Adress-Parameters, mit dem ein Mail-Link den Besucher wiedererkennbar macht. */
export const VISITOR_PARAM = "mc_vid";

/** Signierte Besucherkennung: <Kontakt-ULID>.<HMAC base64url, 43 Zeichen>. */
export const VISITOR_TOKEN_RE = /^[0-9A-HJKMNP-TV-Z]{26}\.[A-Za-z0-9_-]{43}$/;

export function normalizeWebVisitSettings(input: unknown): WebVisitSettings {
  const v = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const id = typeof v.serviceId === "string" ? v.serviceId.trim().toLowerCase() : "";
  const days = typeof v.retentionDays === "number" && Number.isFinite(v.retentionDays) ? Math.round(v.retentionDays) : DEFAULT_WEB_VISIT_SETTINGS.retentionDays;
  return {
    enabled: v.enabled === true,
    serviceId: /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) ? id : DEFAULT_WEB_VISIT_SETTINGS.serviceId,
    retentionDays: Math.min(WEB_VISIT_LIMITS.maxRetentionDays, Math.max(WEB_VISIT_LIMITS.minRetentionDays, days)),
  };
}
