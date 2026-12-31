/**
 * Schreiben nach Photovate – Einstellungen (settings key `crm_write`).
 * Standard: ALLES AUS. Jeder Bereich wird einzeln eingeschaltet; manuelle Einzelübertragungen
 * aus der Oberfläche gehen auch bei ausgeschaltetem Automatikbetrieb.
 */
export const CRM_WRITE_KINDS = ["lead", "newsletter_flag", "note", "task"] as const;
export type CrmWriteKind = (typeof CRM_WRITE_KINDS)[number];

export const CRM_WRITE_KIND_LABEL: Record<CrmWriteKind, string> = {
  lead: "Anfrage → Photovate-Lead",
  newsletter_flag: "Newsletter-Haken",
  note: "Notiz",
  task: "Aufgabe",
};

export interface CrmWriteSettings {
  leads: {
    /** Neue Anfragen automatisch als Photovate-Lead anlegen. */
    enabled: boolean;
    /** Photovate-Quelle (sources.id) je Herkunft: landingpage, google_ads, meta_ads, whatsapp. */
    sources: Record<string, string>;
    /** Anfrage eines Kontakts, den es in Photovate schon gibt: Notiz am Kontakt statt neuem Lead. */
    noteForExisting: boolean;
  };
  newsletter: { enabled: boolean };
  notes: { enabled: boolean };
  tasks: { enabled: boolean };
  /** WhatsApp-Nachrichten von Hand als Notiz nach Photovate übertragen (Knopf im Postfach). */
  whatsapp: { enabled: boolean };
}

export const DEFAULT_CRM_WRITE_SETTINGS: CrmWriteSettings = {
  leads: { enabled: false, sources: {}, noteForExisting: true },
  newsletter: { enabled: false },
  notes: { enabled: false },
  tasks: { enabled: false },
  whatsapp: { enabled: false },
};

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LEAD_SOURCE_KEYS = ["landingpage", "google_ads", "meta_ads", "whatsapp"];

export function normalizeCrmWriteSettings(raw: unknown): CrmWriteSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, Record<string, unknown> | undefined>;
  const on = (o: Record<string, unknown> | undefined) => o?.enabled === true;
  const sources: Record<string, string> = {};
  const rawSources = (r.leads?.sources ?? {}) as Record<string, unknown>;
  for (const k of LEAD_SOURCE_KEYS) {
    const v = rawSources[k];
    if (typeof v === "string" && ID_RE.test(v)) sources[k] = v.toLowerCase();
  }
  return {
    leads: { enabled: on(r.leads), sources, noteForExisting: r.leads?.noteForExisting !== false },
    newsletter: { enabled: on(r.newsletter) },
    notes: { enabled: on(r.notes) },
    tasks: { enabled: on(r.tasks) },
    whatsapp: { enabled: on(r.whatsapp) },
  };
}
