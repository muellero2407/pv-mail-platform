import type { InboundRequest } from "./crm-adapter.js";

/**
 * Quellenneutrale Schnittstelle für eingehende Leads
 * (Landingpage, Google-Ads-Lead-Formular, Meta Lead Ads …).
 * Implementierungen folgen in Phase 3.
 */

export type LeadSourceName = "landingpage" | "google_ads" | "meta_ads" | (string & {});

export type ClickIdType = "gclid" | "gbraid" | "wbraid" | "fbclid" | (string & {});

export interface ParsedLead {
  source: LeadSourceName;
  /** ID der Quelle zur Deduplizierung (Google lead_id, Meta leadgen_id …). */
  externalLeadId: string | null;
  formId?: string | null;
  formName?: string | null;
  campaignId?: string | null;
  campaignName?: string | null;
  adGroupId?: string | null;
  adId?: string | null;
  clickId?: string | null;
  clickIdType?: ClickIdType | null;
  utm?: Record<string, string>;
  isTest: boolean;
  contact: {
    email?: string | null;
    phone?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    postalCode?: string | null;
    city?: string | null;
    [field: string]: unknown;
  };
  /**
   * Ausdrückliche Newsletter-Einwilligung, falls die Quelle sie mitliefert.
   * Fehlt sie, ist der Lead KEINE Einwilligung.
   */
  marketingConsent?: { granted: boolean; text?: string | null } | null;
  rawPayload: unknown;
}

export type VerifyResult =
  | { ok: true }
  | { ok: false; status: number; reason: string };

export interface LeadSource {
  readonly name: LeadSourceName;
  verifyRequest(request: InboundRequest): Promise<VerifyResult>;
  /** Kann mehrere Leads liefern (z. B. gebündelte Meta-Webhooks). */
  parseLead(request: InboundRequest): Promise<ParsedLead[]>;
}

/** Fake für Tests: erwartet Header x-fake-key und JSON-Body im ParsedLead-Format. */
export class FakeLeadSource implements LeadSource {
  constructor(
    readonly name: LeadSourceName = "fake",
    private readonly key = "fake-key",
  ) {}

  async verifyRequest(request: InboundRequest): Promise<VerifyResult> {
    return request.headers.get("x-fake-key") === this.key
      ? { ok: true }
      : { ok: false, status: 401, reason: "invalid key" };
  }

  async parseLead(request: InboundRequest): Promise<ParsedLead[]> {
    const body = JSON.parse(request.rawBody) as Partial<ParsedLead> | Partial<ParsedLead>[];
    const items = Array.isArray(body) ? body : [body];
    return items.map((item) => ({
      source: this.name,
      externalLeadId: item.externalLeadId ?? null,
      isTest: item.isTest ?? false,
      contact: item.contact ?? {},
      marketingConsent: item.marketingConsent ?? null,
      rawPayload: item,
      ...item,
    }));
  }
}
