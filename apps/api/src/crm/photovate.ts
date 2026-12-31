import {
  isValidEmail,
  normalizeEmail,
  type CrmAdapter,
  type CrmContact,
  type CrmDeal,
  type CrmLookupItem,
  type CrmLookups,
  type ListParams,
  type ListResult,
} from "@pv/shared";

/**
 * Photovate 2 über die „PV2 Supabase API“ (PostgREST), nur LESEND (Schreiben: crm/photovate-write.ts + crm/writes.ts).
 * Felder live geprüft am 2026-12-09 (die veröffentlichte Spezifikation ist unvollständig,
 * z. B. fehlt dort `newsletter`). Bewusst NICHT abgefragt: IBAN, Steuernummern,
 * Geo-Koordinaten, Bemerkungen. Geburtsdatum auf Wunsch des Nutzers (2026-12-09); Anrede/Titel für Platzhalter (2026-12-14).
 */

export const CONTACT_COLUMNS = [
  "id",
  "type",
  "first_name",
  "last_name",
  "company_name",
  "primary_email",
  "all_emails",
  "primary_phone",
  "street",
  "postal_code",
  "city",
  "country_code",
  "tags",
  "archive",
  "newsletter",
  "date_of_birth",
  "salutation",
  "title",
  "updated_at",
] as const;

export const DEAL_COLUMNS = [
  "id",
  "contact_id",
  "deal_number",
  "status_id",
  "project_type_id",
  "source_id",
  "is_archived",
  "order_amount",
  "created_at",
  "updated_at",
] as const;

const MAX_LIMIT = 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PhotovateConfig {
  /** z. B. https://<projekt>.supabase.co/rest/v1 */
  restUrl: string;
  /** Öffentlicher Anon-Key (steht in der Photovate-Doku). */
  anonKey: string;
  /** Geheimer API-Schlüssel des Mandanten. */
  apiToken: string;
  fetch?: typeof fetch;
  /** Für Tests: Wartezeit zwischen Wiederholungen. */
  sleep?: (ms: number) => Promise<void>;
}

export interface RegistrationDocument {
  id: string;
  fileName: string;
  fileUrl: string | null;
  fileSize: number | null;
  orderId: string | null;
  dealId: string | null;
  createdAt: string;
}

export interface PhotovateAppointment {
  id: string;
  typeId: string | null;
  typeName: string | null;
  statusId: string | null;
  startAt: string;
  endAt: string | null;
  allDay: boolean;
  dealId: string | null;
  orderId: string | null;
  number: string | null;
  /** Photovate-Kontakt (über Auftrag, sonst Projekt) */
  contactExternalId: string | null;
  updatedAt: string;
}

export class PhotovateApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "PhotovateApiError";
  }
}

type Row = Record<string, unknown>;

export class PhotovateAdapter implements CrmAdapter {
  readonly name = "photovate";
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly config: PhotovateConfig) {
    if (!config.restUrl.startsWith("https://")) throw new Error("PHOTOVATE_REST_URL muss mit https:// beginnen");
    if (!config.anonKey || !config.apiToken) throw new Error("Photovate-Zugang ist nicht konfiguriert");
    this.fetchImpl = config.fetch ?? ((input, init) => fetch(input, init));
    this.sleep = config.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async listContacts(params: ListParams = {}): Promise<ListResult<CrmContact>> {
    // enhanced_contacts.updated_at ist „timestamp without time zone“ → Vergleichswert ohne Zone.
    const rows = await this.listRows("enhanced_contacts", CONTACT_COLUMNS, params, toNaiveUtc);
    return { items: rows.items.map(mapContact), nextCursor: rows.nextCursor };
  }

  async getContact(externalId: string): Promise<CrmContact | null> {
    if (!UUID_RE.test(externalId)) return null;
    const rows = await this.get("enhanced_contacts", { select: CONTACT_COLUMNS.join(","), id: `eq.${externalId}`, limit: "1" });
    return rows[0] ? mapContact(rows[0]) : null;
  }

  async listDeals(params: ListParams = {}): Promise<ListResult<CrmDeal>> {
    const rows = await this.listRows("deals", DEAL_COLUMNS, params, (iso) => iso);
    return { items: rows.items.map(mapDeal), nextCursor: rows.nextCursor };
  }

  async getLookups(): Promise<CrmLookups> {
    const [statuses, sources, tags, types] = await Promise.all([
      this.get("deal_statuses", { select: "id,status,internal_id,sort_order,is_template", order: "sort_order.asc" }),
      this.get("sources", { select: "id,name,is_deleted,is_system", order: "sort_order.asc" }),
      this.get("tags", { select: "id,name", order: "sort_order.asc" }),
      this.get("project_types", { select: "id,name,is_deleted", order: "name.asc" }),
    ]);
    return {
      dealStatuses: statuses.map((r) =>
        lookup(r, "status", { internalId: r.internal_id ?? null, sortOrder: r.sort_order ?? null, isTemplate: r.is_template === true }),
      ),
      sources: sources.map((r) => lookup(r, "name", { deleted: r.is_deleted === true, system: r.is_system === true })),
      tags: tags.map((r) => lookup(r, "name")),
      projectTypes: types.map((r) => lookup(r, "name", { deleted: r.is_deleted === true })),
    };
  }

  /**
   * Registrierungsbestätigungen im Photovate-Dokumentenspeicher (Tabelle dms, dokumentiert): PDFs, deren Dateiname mit SEE
   * beginnt, aufsteigend nach Anlagezeit (Lesemarke created_at + id).
   */
  async listRegistrationDocuments(after: { createdAt: string; id: string } | null, limit: number): Promise<RegistrationDocument[]> {
    const query: Record<string, string> = {
      select: "id,file_name,file_url,file_size,order_id,deal_id,created_at",
      file_name: "like.SEE*",
      mime_type: "eq.application/pdf",
      order: "created_at.asc,id.asc",
      limit: String(Math.min(Math.max(limit, 1), 50)),
    };
    if (after) {
      if (!UUID_RE.test(after.id) || Number.isNaN(Date.parse(after.createdAt))) throw new Error("Ungültige Lesemarke");
      query.or = `(created_at.gt.${after.createdAt},and(created_at.eq.${after.createdAt},id.gt.${after.id}))`;
    }
    const rows = await this.get("dms", query);
    return rows.map((r) => ({
      id: String(r.id),
      fileName: String(r.file_name ?? ""),
      fileUrl: typeof r.file_url === "string" ? r.file_url : null,
      fileSize: typeof r.file_size === "number" ? r.file_size : null,
      orderId: typeof r.order_id === "string" ? r.order_id : null,
      dealId: typeof r.deal_id === "string" ? r.deal_id : null,
      createdAt: String(r.created_at),
    }));
  }

  /** Terminarten des Kalenders (appointment_types, dokumentiert). */
  async listAppointmentTypes(): Promise<{ id: string; name: string; deleted: boolean }[]> {
    const rows = await this.get("appointment_types", { select: "id,name,is_deleted", order: "sort_order.asc" });
    return rows.map((r) => ({ id: String(r.id), name: String(r.name ?? "").trim(), deleted: r.is_deleted === true }));
  }

  /** Terminstatus (appointment_statuses, dokumentiert): live Planned, Preliminary, Completed, Delivered, RequiresRework. */
  async listAppointmentStatuses(): Promise<{ id: string; status: string }[]> {
    const rows = await this.get("appointment_statuses", { select: "id,status" });
    return rows.map((r) => ({ id: String(r.id), status: String(r.status ?? "").trim() }));
  }

  /**
   * Termine (View enhanced_appointments, dokumentiert) der genannten Arten – nur Zeit, Status, Verknüpfung und Kontakt-ID,
   * KEINE Titel/Beschreibungen/Notizen. Aufsteigend nach updated_at (Lesemarke).
   */
  async listAppointments(o: { typeIds: string[]; updatedSince?: string | null; startFrom?: string | null; limit: number }): Promise<PhotovateAppointment[]> {
    const ids = o.typeIds.filter((x) => UUID_RE.test(x));
    if (!ids.length) return [];
    const query: Record<string, string> = {
      select: "id,type_id,appointment_type,status_id,start_date,end_date,is_all_day,deal_id,order_id,deal_number,order_number,deal_contact_id,order_contact_id,updated_at",
      type_id: `in.(${ids.join(",")})`,
      order: "updated_at.asc,id.asc",
      limit: String(Math.min(Math.max(o.limit, 1), MAX_LIMIT)),
    };
    const and: string[] = [];
    if (o.updatedSince) and.push(`updated_at.gte.${new Date(o.updatedSince).toISOString()}`);
    if (o.startFrom) and.push(`start_date.gte.${new Date(o.startFrom).toISOString()}`);
    if (and.length) query.and = `(${and.join(",")})`;
    const rows = await this.get("enhanced_appointments", query);
    return rows.map((r) => ({
      id: String(r.id),
      typeId: text(r.type_id),
      typeName: text(r.appointment_type),
      statusId: text(r.status_id),
      startAt: toUtcIso(r.start_date) ?? "",
      endAt: toUtcIso(r.end_date),
      allDay: r.is_all_day === true,
      dealId: text(r.deal_id),
      orderId: text(r.order_id),
      number: text(r.order_number) ?? text(r.deal_number),
      contactExternalId: text(r.order_contact_id) ?? text(r.deal_contact_id),
      updatedAt: toUtcIso(r.updated_at) ?? "",
    })).filter((a) => a.startAt);
  }

  /** Ort je Termin (appointments.location, dokumentiert – fehlt in der View). */
  async appointmentLocations(ids: string[]): Promise<Map<string, string | null>> {
    const ok = ids.filter((x) => UUID_RE.test(x));
    const out = new Map<string, string | null>();
    for (let i = 0; i < ok.length; i += 100) {
      const rows = await this.get("appointments", { select: "id,location", id: `in.(${ok.slice(i, i + 100).join(",")})` });
      for (const r of rows) out.set(String(r.id), text(r.location));
    }
    return out;
  }

  /** Welche der Termine gibt es noch? (gelöschte Termine fehlen) */
  async existingAppointmentIds(ids: string[]): Promise<Set<string>> {
    const ok = ids.filter((x) => UUID_RE.test(x));
    const out = new Set<string>();
    for (let i = 0; i < ok.length; i += 100) {
      const rows = await this.get("appointments", { select: "id", id: `in.(${ok.slice(i, i + 100).join(",")})` });
      for (const r of rows) out.add(String(r.id));
    }
    return out;
  }

  /** Photovate-Kontakt eines Auftrags bzw. Projekts (orders.contact_id / deals.contact_id). */
  async ownerContactId(table: "orders" | "deals", id: string): Promise<string | null> {
    if (!UUID_RE.test(id)) return null;
    const rows = await this.get(table, { select: "contact_id", id: `eq.${id}`, limit: "1" });
    const v = rows[0]?.contact_id;
    return typeof v === "string" ? v : null;
  }

  /** Datei aus dem Photovate-Speicher laden – nur Adressen im Speicher desselben Projekts (file_url aus dms). */
  async downloadDocument(fileUrl: string, maxBytes: number): Promise<Uint8Array> {
    const own = new URL(this.config.restUrl);
    let url: URL;
    try {
      url = new URL(fileUrl);
    } catch {
      throw new PhotovateApiError(0, "Ungültige Datei-Adresse", false);
    }
    if (url.protocol !== "https:" || url.host !== own.host || !url.pathname.startsWith("/storage/v1/object/")) {
      throw new PhotovateApiError(0, "Datei liegt nicht im Photovate-Speicher", false);
    }
    const res = await this.fetchImpl(url.toString(), {
      headers: { apikey: this.config.anonKey, authorization: `Bearer ${this.config.apiToken}` },
      redirect: "manual",
    });
    if (!res.ok) throw new PhotovateApiError(res.status, `Photovate-Datei: HTTP ${res.status}`, res.status === 429 || res.status >= 500);
    const len = Number(res.headers.get("content-length") ?? "0");
    if (len > maxBytes) throw new PhotovateApiError(413, "Datei zu groß", false);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > maxBytes) throw new PhotovateApiError(413, "Datei zu groß", false);
    return bytes;
  }

  /** Blättern per Schlüssel (id aufsteigend) – stabil, auch wenn sich Daten währenddessen ändern. */
  private async listRows(
    table: string,
    columns: readonly string[],
    params: ListParams,
    formatSince: (iso: string) => string,
  ): Promise<ListResult<Row>> {
    const limit = Math.min(Math.max(params.limit ?? MAX_LIMIT, 1), MAX_LIMIT);
    const query: Record<string, string> = { select: columns.join(","), order: "id.asc", limit: String(limit) };
    if (params.cursor) {
      if (!UUID_RE.test(params.cursor)) throw new Error("Ungültiger Cursor");
      query.id = `gt.${params.cursor}`;
    }
    if (params.updatedSince) {
      const since = new Date(params.updatedSince);
      if (Number.isNaN(since.getTime())) throw new Error("Ungültiges updatedSince");
      query.updated_at = `gte.${formatSince(since.toISOString())}`;
    }
    const items = await this.get(table, query);
    const last = items.at(-1);
    return { items, nextCursor: items.length === limit && last ? String(last.id) : null };
  }

  private async get(table: string, query: Record<string, string>): Promise<Row[]> {
    const url = `${this.config.restUrl.replace(/\/+$/, "")}/${table}?${new URLSearchParams(query)}`;
    const delays = [500, 2000];
    for (let attempt = 0; ; attempt++) {
      let error: PhotovateApiError;
      try {
        const res = await this.fetchImpl(url, {
          headers: {
            apikey: this.config.anonKey,
            authorization: `Bearer ${this.config.apiToken}`,
            accept: "application/json",
          },
          redirect: "manual", // Workers kennt redirect: "error" nicht
        });
        if (res.ok) {
          const body: unknown = await res.json();
          if (!Array.isArray(body)) throw new PhotovateApiError(res.status, `Unerwartete Antwort von ${table}`, false);
          return body as Row[];
        }
        const retryable = res.status === 429 || res.status >= 500;
        error = new PhotovateApiError(res.status, `Photovate ${table}: HTTP ${res.status} ${await errorText(res)}`, retryable);
      } catch (e) {
        if (e instanceof PhotovateApiError) throw e;
        error = new PhotovateApiError(0, `Photovate ${table}: ${e instanceof Error ? e.message : String(e)}`, true);
      }
      const delay = delays[attempt];
      if (!error.retryable || delay === undefined) throw error;
      await this.sleep(delay);
    }
  }
}

export function createPhotovateAdapter(env: {
  PHOTOVATE_REST_URL?: string;
  PHOTOVATE_ANON_KEY?: string;
  PHOTOVATE_API_TOKEN?: string;
}, fetchImpl?: typeof fetch): PhotovateAdapter {
  return new PhotovateAdapter({
    restUrl: env.PHOTOVATE_REST_URL ?? "",
    anonKey: env.PHOTOVATE_ANON_KEY ?? "",
    apiToken: env.PHOTOVATE_API_TOKEN ?? "",
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
}

// ---------------------------------------------------------------------------
// Abbildung Photovate → neutrale Typen
// ---------------------------------------------------------------------------

export function mapContact(r: Row): CrmContact {
  const emails: string[] = [];
  const add = (raw: unknown) => {
    if (typeof raw !== "string") return;
    for (const part of raw.split(/[,;]/)) {
      const e = normalizeEmail(part);
      if (e && isValidEmail(e) && !emails.includes(e)) emails.push(e);
    }
  };
  add(r.primary_email);
  add(r.all_emails);
  return {
    externalId: String(r.id),
    email: emails[0] ?? null,
    emails,
    phone: text(r.primary_phone),
    firstName: text(r.first_name),
    lastName: text(r.last_name),
    company: text(r.company_name),
    street: text(r.street),
    postalCode: text(r.postal_code),
    city: text(r.city),
    country: text(r.country_code)?.toUpperCase() ?? null,
    tags: typeof r.tags === "string" ? r.tags.split(",").map((t) => t.trim()).filter(Boolean) : [],
    contactType: text(r.type),
    birthDate: toBerlinDate(r.date_of_birth),
    salutation: text(r.salutation),
    title: text(r.title),
    archived: r.archive === true,
    newsletterFlag: r.newsletter === true,
    updatedAt: toUtcIso(r.updated_at),
  };
}

export function mapDeal(r: Row): CrmDeal {
  const amount = typeof r.order_amount === "number" ? r.order_amount : Number.parseFloat(String(r.order_amount ?? ""));
  return {
    externalId: String(r.id),
    contactExternalId: String(r.contact_id),
    dealNumber: text(r.deal_number),
    statusId: text(r.status_id),
    projectTypeId: text(r.project_type_id),
    sourceId: text(r.source_id),
    archived: r.is_archived === true,
    amount: Number.isFinite(amount) ? amount : null,
    createdAt: toUtcIso(r.created_at),
    updatedAt: toUtcIso(r.updated_at),
  };
}

/**
 * Photovate liefert teils „timestamp without time zone“ (z. B. 2026-11-11T07:55:31).
 * Supabase speichert in UTC → ohne Zone als UTC lesen.
 */
export function toUtcIso(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  const hasZone = /(Z|[+-]\d{2}(:?\d{2})?)$/.test(value);
  const d = new Date(hasZone ? value : `${value}Z`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Photovate speichert Geburtsdaten als Zeitpunkt; teils Mitternacht UTC, teils Mitternacht
 * deutscher Zeit (= 22:00/23:00 UTC am Vortag). Kalenderdatum daher in Europe/Berlin bilden.
 */
export function toBerlinDate(value: unknown): string | null {
  const iso = toUtcIso(value);
  if (!iso) return null;
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(iso),
  );
}

function toNaiveUtc(iso: string): string {
  return iso.replace(/Z$/, "");
}

function text(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t : null;
}

function lookup(r: Row, nameField: string, meta?: Record<string, unknown>): CrmLookupItem {
  return { id: String(r.id), name: String(r[nameField] ?? "").trim(), ...(meta ? { meta } : {}) };
}

async function errorText(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { message?: string; code?: string };
    return [body.code, body.message].filter(Boolean).join(" ").slice(0, 200);
  } catch {
    return "";
  }
}
