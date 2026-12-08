/**
 * Schnittstelle zum führenden CRM (Photovate 2).
 * Die konkrete Implementierung folgt in Phase 2 strikt nach der offiziellen API-Doku.
 * Hier nur fachlich neutrale Typen, keine Annahmen über Photovate-Endpunkte.
 */

export interface CrmContact {
  /** Fester fachlicher Schlüssel im CRM (Photovate-ID). */
  externalId: string;
  email?: string | null;
  phone?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  company?: string | null;
  /** Weitere Felder, Mapping in Phase 2. */
  attributes: Record<string, unknown>;
  /** Letzte Änderung im CRM (UTC, ISO-8601), falls bekannt. */
  updatedAt?: string | null;
}

export interface ListContactsParams {
  cursor?: string | null;
  updatedSince?: string | null;
  limit?: number;
}

export interface ListContactsResult {
  contacts: CrmContact[];
  nextCursor: string | null;
}

export interface CrmWebhookEvent {
  type: string;
  externalId: string | null;
  payload: unknown;
}

export interface InboundRequest {
  method: string;
  url: string;
  headers: Headers;
  rawBody: string;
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
  listContacts(params?: ListContactsParams): Promise<ListContactsResult>;
  getContact(externalId: string): Promise<CrmContact | null>;
  /** Prüft Echtheit eines eingehenden Webhooks. Gibt null zurück, wenn ungültig. */
  verifyWebhook(request: InboundRequest): Promise<CrmWebhookEvent | null>;
  writeActivity(activity: CrmActivity): Promise<void>;
}

/** In-Memory-Fake für Tests. */
export class FakeCrmAdapter implements CrmAdapter {
  readonly name = "fake";
  readonly activities: CrmActivity[] = [];
  private readonly contacts: CrmContact[];

  constructor(
    contacts: CrmContact[] = [],
    private readonly webhookSecret = "fake-secret",
  ) {
    this.contacts = [...contacts];
  }

  async listContacts(params: ListContactsParams = {}): Promise<ListContactsResult> {
    const limit = params.limit ?? 100;
    const start = params.cursor ? Number(params.cursor) : 0;
    const filtered = params.updatedSince
      ? this.contacts.filter((c) => (c.updatedAt ?? "") >= params.updatedSince!)
      : this.contacts;
    const page = filtered.slice(start, start + limit);
    const next = start + limit < filtered.length ? String(start + limit) : null;
    return { contacts: page, nextCursor: next };
  }

  async getContact(externalId: string): Promise<CrmContact | null> {
    return this.contacts.find((c) => c.externalId === externalId) ?? null;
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
