/**
 * Schnittstelle zum führenden CRM (Photovate 2).
 * Fachlich neutrale Typen; die Photovate-Implementierung liegt in apps/api/src/crm/photovate
 * und hält sich strikt an die geprüften Felder (siehe CLAUDE.md, „Photovate-API“).
 */

export interface CrmContact {
  /** Fester fachlicher Schlüssel im CRM (Photovate-ID). */
  externalId: string;
  /** Haupt-E-Mail (normalisiert), sonst die erste gültige aus `emails`. */
  email: string | null;
  /** Alle gültigen E-Mail-Adressen (normalisiert, ohne Duplikate). */
  emails: string[];
  phone: string | null;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  street: string | null;
  postalCode: string | null;
  city: string | null;
  /** ISO-3166-Alpha-2, z. B. "DE". */
  country: string | null;
  tags: string[];
  /** Kontaktart im CRM (Photovate: customer | contact | representative). */
  contactType: string | null;
  /** Geburtsdatum als Kalenderdatum (YYYY-MM-DD, deutsche Zeit). */
  birthDate: string | null;
  /** Anrede im CRM (Photovate: "male" | "female"), für Platzhalter wie {{briefanrede}}. */
  salutation?: string | null;
  /** Akademischer Titel im CRM (Photovate z. B. "Dr." oder Schlüssel wie "dr-med"). */
  title?: string | null;
  archived: boolean;
  /**
   * Haken „Hat dem Newsletter zugestimmt“ im CRM. Nur ein Hinweis –
   * KEIN Einwilligungsnachweis; angemeldet wird erst nach Double-Opt-in.
   */
  newsletterFlag: boolean;
  /** Letzte Änderung im CRM (UTC, ISO-8601). */
  updatedAt: string | null;
}

export interface CrmDeal {
  externalId: string;
  contactExternalId: string;
  dealNumber: string | null;
  statusId: string | null;
  projectTypeId: string | null;
  sourceId: string | null;
  archived: boolean;
  /** Auftragswert netto, falls gepflegt. */
  amount: number | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface CrmLookupItem {
  id: string;
  name: string;
  /** z. B. Reihenfolge oder System-Kennung (Photovate: internal_id 1=neu, 2=gewonnen, 3=verloren). */
  meta?: Record<string, unknown>;
}

export interface CrmLookups {
  dealStatuses: CrmLookupItem[];
  sources: CrmLookupItem[];
  tags: CrmLookupItem[];
  projectTypes: CrmLookupItem[];
}

export interface ListParams {
  /** Undurchsichtiger Cursor aus dem vorherigen Ergebnis. */
  cursor?: string | null;
  /** Nur Datensätze, die seit diesem Zeitpunkt (UTC, ISO-8601) geändert wurden. */
  updatedSince?: string | null;
  limit?: number;
}

/** @deprecated Name aus Phase 1 – ListParams verwenden. */
export type ListContactsParams = ListParams;

export interface ListResult<T> {
  items: T[];
  nextCursor: string | null;
}

export interface InboundRequest {
  method: string;
  url: string;
  headers: Headers;
  rawBody: string;
}

export interface CrmWebhookEvent {
  type: string;
  externalId: string | null;
  payload: unknown;
}

export interface CrmActivity {
  contactExternalId: string;
  /** z. B. email.sent, email.unsubscribed, lead.received */
  type: string;
  subject: string;
  body?: string;
  occurredAt: string;
  metadata?: Record<string, unknown>;
}

export interface CrmAdapter {
  readonly name: string;
  listContacts(params?: ListParams): Promise<ListResult<CrmContact>>;
  getContact(externalId: string): Promise<CrmContact | null>;
  listDeals(params?: ListParams): Promise<ListResult<CrmDeal>>;
  getLookups(): Promise<CrmLookups>;
  /** Nur wenn das CRM Webhooks anbietet (Photovate: nein). Gibt null zurück, wenn ungültig. */
  verifyWebhook?(request: InboundRequest): Promise<CrmWebhookEvent | null>;
  /** Schreibzugriff – erst nach ausdrücklicher Freigabe implementieren. */
  writeActivity?(activity: CrmActivity): Promise<void>;
}

/** Hilfsfunktion für Fakes/Tests: Kontakt mit Standardwerten. */
export function crmContact(partial: Partial<CrmContact> & { externalId: string }): CrmContact {
  return {
    email: null,
    emails: [],
    phone: null,
    firstName: null,
    lastName: null,
    company: null,
    street: null,
    postalCode: null,
    city: null,
    country: null,
    tags: [],
    contactType: null,
    birthDate: null,
    archived: false,
    newsletterFlag: false,
    updatedAt: null,
    ...partial,
  };
}

/** In-Memory-Fake für Tests. */
export class FakeCrmAdapter implements CrmAdapter {
  readonly name = "fake";
  readonly activities: CrmActivity[] = [];
  readonly contacts: CrmContact[];
  readonly deals: CrmDeal[];

  constructor(
    contacts: CrmContact[] = [],
    deals: CrmDeal[] = [],
    private readonly lookups: CrmLookups = { dealStatuses: [], sources: [], tags: [], projectTypes: [] },
    private readonly webhookSecret = "fake-secret",
  ) {
    this.contacts = [...contacts];
    this.deals = [...deals];
  }

  async listContacts(params: ListParams = {}): Promise<ListResult<CrmContact>> {
    return page(this.contacts, params);
  }

  async getContact(externalId: string): Promise<CrmContact | null> {
    return this.contacts.find((c) => c.externalId === externalId) ?? null;
  }

  async listDeals(params: ListParams = {}): Promise<ListResult<CrmDeal>> {
    return page(this.deals, params);
  }

  async getLookups(): Promise<CrmLookups> {
    return this.lookups;
  }

  async verifyWebhook(request: InboundRequest): Promise<CrmWebhookEvent | null> {
    if (request.headers.get("x-fake-secret") !== this.webhookSecret) return null;
    const payload = JSON.parse(request.rawBody) as { type?: string; externalId?: string };
    return { type: payload.type ?? "unknown", externalId: payload.externalId ?? null, payload };
  }

  async writeActivity(activity: CrmActivity): Promise<void> {
    this.activities.push(activity);
  }
}

function page<T extends { updatedAt: string | null }>(all: T[], params: ListParams): ListResult<T> {
  const limit = params.limit ?? 100;
  const start = params.cursor ? Number(params.cursor) : 0;
  const filtered = params.updatedSince ? all.filter((x) => (x.updatedAt ?? "") >= params.updatedSince!) : all;
  const items = filtered.slice(start, start + limit);
  return { items, nextCursor: start + limit < filtered.length ? String(start + limit) : null };
}
