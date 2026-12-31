/**
 * Schreiben nach Photovate über die „PV2 Supabase API“ (PostgREST).
 *
 * Nur dokumentierte Tabellen/Spalten (Spezifikation pv2_supabase_api.yaml, geprüft 2026-12-14):
 *   persons (first_name, last_name, tenant_id – Pflicht), addresses (street, postal_code, city, country_id, tenant_id),
 *   leads (person_id, address_id, email, phone_number, source_id, source_info, status, tenant_id – email/phone_number NOT NULL,
 *          Photovate selbst speichert fehlende E-Mail als ""), notes (note, record_table_name, record_id, tenant_id),
 *   tasks (task_number, task_type, title, description, priority, status, is_decision, due_date, assigned_to, deal_id, tenant_id),
 *   rpc/generate_task_number {p_tenant_id}.
 * Ausnahme: `contacts.newsletter` fehlt in der Spezifikation, ist live aber vorhanden (Abfrage 2026-12-09/14).
 * NICHT verwendet: create_contact/create_deal/update_person_contact (Format von `p jsonb` undokumentiert).
 *
 * POST wird nie automatisch wiederholt (nicht idempotent) – Wiederholung macht die Warteschlange (crm/writes.ts),
 * die angelegte IDs zwischenspeichert und dort weitermacht.
 */
import { PhotovateApiError } from "./photovate.js";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface PhotovateWriteConfig {
  restUrl: string;
  anonKey: string;
  apiToken: string;
  fetch?: FetchLike;
}

type Row = Record<string, unknown>;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);

export class PhotovateWriter {
  private readonly fetchImpl: FetchLike;
  /** Anzahl Aufrufe (Takt-Budget). */
  calls = 0;

  constructor(private readonly config: PhotovateWriteConfig) {
    if (!config.restUrl.startsWith("https://")) throw new Error("PHOTOVATE_REST_URL muss mit https:// beginnen");
    if (!config.anonKey || !config.apiToken) throw new Error("Photovate-Zugang ist nicht konfiguriert");
    this.fetchImpl = config.fetch ?? ((input, init) => fetch(input, init));
  }

  /** Mandanten-ID (alle Datensätze gehören zu genau einem Mandanten). */
  async tenantId(): Promise<string> {
    const rows = await this.request("GET", "contacts", { select: "tenant_id", limit: "1" });
    const id = rows[0]?.tenant_id;
    if (!isUuid(id)) throw new PhotovateApiError(0, "Photovate: Mandant nicht ermittelbar", false);
    return id;
  }

  /** Land Deutschland (Photovate-Anfragen haben immer eine Anschrift mit Land). */
  async countryId(code = "DE"): Promise<string | null> {
    const rows = await this.request("GET", "countries", { select: "id", country_code: `eq.${code}`, limit: "1" });
    return isUuid(rows[0]?.id) ? (rows[0]!.id as string) : null;
  }

  async listEmployees(): Promise<{ id: string; name: string }[]> {
    const rows = await this.request("GET", "employees", { select: "id,first_name,last_name,archive", archive: "eq.false", order: "last_name.asc" });
    return rows
      .filter((r) => isUuid(r.id))
      .map((r) => ({ id: String(r.id), name: [r.first_name, r.last_name].filter((x) => typeof x === "string" && x.trim()).join(" ") || "(ohne Namen)" }));
  }

  async createPerson(v: { tenantId: string; firstName: string; lastName: string }): Promise<string> {
    return this.insert("persons", { tenant_id: v.tenantId, first_name: v.firstName, last_name: v.lastName });
  }

  async createAddress(v: { tenantId: string; street: string | null; postalCode: string | null; city: string | null; countryId: string | null }): Promise<string> {
    return this.insert("addresses", { tenant_id: v.tenantId, street: v.street, postal_code: v.postalCode, city: v.city, country_id: v.countryId });
  }

  async createLead(v: {
    tenantId: string;
    personId: string;
    addressId: string | null;
    email: string | null;
    phone: string | null;
    sourceId: string | null;
    sourceInfo: string | null;
  }): Promise<string> {
    return this.insert("leads", {
      tenant_id: v.tenantId,
      person_id: v.personId,
      address_id: v.addressId,
      email: v.email ?? "",
      phone_number: v.phone ?? "",
      source_id: v.sourceId,
      source_info: v.sourceInfo,
      status: "open",
    });
  }

  /** Status eines Photovate-Leads (z. B. ob er schon in ein Projekt umgewandelt wurde). */
  async leadStatus(id: string): Promise<string | null> {
    if (!isUuid(id)) return null;
    const rows = await this.request("GET", "leads", { select: "status,archived", id: `eq.${id}`, limit: "1" });
    if (!rows[0]) return null;
    return rows[0].archived === true ? "archived" : String(rows[0].status ?? "");
  }

  async createNote(v: { tenantId: string; table: "contacts" | "leads" | "deals"; recordId: string; text: string }): Promise<string> {
    return this.insert("notes", { tenant_id: v.tenantId, note: v.text, record_table_name: v.table, record_id: v.recordId });
  }

  async createTask(v: {
    tenantId: string;
    title: string;
    description: string | null;
    dueDate: string | null;
    priority: "low" | "medium" | "high";
    assignedTo: string | null;
    dealId: string | null;
  }): Promise<{ id: string; taskNumber: string }> {
    const taskNumber = await this.generateTaskNumber(v.tenantId);
    const id = await this.insert("tasks", {
      tenant_id: v.tenantId,
      task_number: taskNumber,
      task_type: "manual",
      title: v.title,
      description: v.description,
      priority: v.priority,
      status: "open",
      is_decision: false,
      due_date: v.dueDate,
      assigned_to: v.assignedTo,
      deal_id: v.dealId,
    });
    return { id, taskNumber };
  }

  /** Haken „Newsletter“ am Photovate-Kontakt. Wirft, wenn der Kontakt nicht (mehr) existiert. */
  async setNewsletterFlag(contactId: string, value: boolean): Promise<void> {
    if (!isUuid(contactId)) throw new PhotovateApiError(0, "Ungültige Photovate-ID", false);
    const rows = await this.request("PATCH", "contacts", { id: `eq.${contactId}`, select: "id,newsletter" }, { newsletter: value });
    if (!rows.length) throw new PhotovateApiError(404, "Photovate-Kontakt nicht gefunden (oder keine Berechtigung)", false);
    if (rows[0]!.newsletter !== value) throw new PhotovateApiError(0, "Photovate hat den Haken nicht übernommen", false);
  }

  /** Aufräumen, wenn ein mehrteiliger Vorgang abbricht (Fehler werden ignoriert). */
  /** Mitarbeiter des API-Tokens (rpc/get_current_employee_id, dokumentiert) – Photovate zeigt ihn als Ersteller. */
  async currentEmployeeId(): Promise<string | null> {
    const body = await this.call("rpc/get_current_employee_id", {}).catch(() => null);
    const v = Array.isArray(body) ? body[0] : body;
    return isUuid(v) ? v : null;
  }

  /** Dokumentart nach Name (Tabelle document_types, z. B. „Bilder“). */
  async documentTypeId(title: string): Promise<string | null> {
    const rows = await this.request("GET", "document_types", { select: "id", title: `eq.${title}`, limit: "1" });
    return isUuid(rows[0]?.id) ? (rows[0]!.id as string) : null;
  }

  /**
   * Datei als Photovate-Dokument ablegen – so, wie Photovate selbst (und der SLD Designer) es tut:
   * Speicher-Bucket = Mandant, Objekt `dms/<Dokument-ID>`, dazu eine Zeile in `dms` (dokumentiert).
   * Der Speicher-Upload selbst steht NICHT in der API-Doku (Standard-Supabase-Storage); geprüft an
   * Photovates eigenen Einträgen (file_url …/storage/v1/object/public/<Mandant>/dms/<id>, file_path dms/<id>).
   * Idempotent: gleiche Dokument-ID überschreibt die Datei (x-upsert), eine schon vorhandene dms-Zeile gilt als erledigt.
   */
  async uploadDocument(v: {
    tenantId: string;
    dmsId: string;
    fileName: string;
    mime: string;
    bytes: Uint8Array | ArrayBuffer;
    dealId: string;
    documentTypeId: string;
    createdBy: string | null;
  }): Promise<void> {
    if (!isUuid(v.tenantId) || !isUuid(v.dmsId) || !isUuid(v.dealId) || !isUuid(v.documentTypeId)) {
      throw new PhotovateApiError(0, "Photovate-Dokument: ungültige ID", false);
    }
    const base = this.storageBase();
    const path = `dms/${v.dmsId}`;
    const objectUrl = `${base}/storage/v1/object/${v.tenantId}/${path}`;
    const size = v.bytes instanceof ArrayBuffer ? v.bytes.byteLength : v.bytes.byteLength;
    this.calls++;
    let up: Response;
    try {
      up = await this.fetchImpl(objectUrl, {
        method: "POST",
        headers: {
          apikey: this.config.anonKey,
          authorization: `Bearer ${this.config.apiToken}`,
          "content-type": v.mime,
          "x-upsert": "true",
          "cache-control": "3600",
        },
        body: v.bytes,
        redirect: "manual",
      });
    } catch (e) {
      throw new PhotovateApiError(0, `Photovate-Speicher: ${e instanceof Error ? e.message : String(e)}`, true);
    }
    if (!up.ok) {
      const text = (await up.text().catch(() => "")).slice(0, 200);
      throw new PhotovateApiError(up.status, `Photovate-Speicher nimmt die Datei nicht an: HTTP ${up.status} ${text}`.trim(), up.status === 429 || up.status >= 500);
    }
    const now = new Date().toISOString();
    try {
      await this.request("POST", "dms", { select: "id" }, {
        id: v.dmsId,
        tenant_id: v.tenantId,
        file_name: v.fileName,
        file_size: size,
        mime_type: v.mime,
        document_type_id: v.documentTypeId,
        file_url: `${base}/storage/v1/object/public/${v.tenantId}/${path}`,
        file_path: path,
        deal_id: v.dealId,
        created_by: v.createdBy,
        created_at: now,
        updated_at: now,
      });
    } catch (e) {
      // Zeile gibt es schon (Wiederholung nach Abbruch) → erledigt.
      if (e instanceof PhotovateApiError && e.status === 409) return;
      // Keine verwaiste Datei zurücklassen.
      this.calls++;
      await this.fetchImpl(objectUrl, {
        method: "DELETE",
        headers: { apikey: this.config.anonKey, authorization: `Bearer ${this.config.apiToken}` },
        redirect: "manual",
      }).catch(() => undefined);
      throw e;
    }
  }

  private storageBase(): string {
    const rest = this.config.restUrl.replace(/\/+$/, "");
    if (!rest.endsWith("/rest/v1")) throw new PhotovateApiError(0, "PHOTOVATE_REST_URL endet nicht auf /rest/v1", false);
    return rest.slice(0, -"/rest/v1".length);
  }

  async deleteQuietly(table: "persons" | "addresses", id: string): Promise<void> {
    if (!isUuid(id)) return;
    await this.request("DELETE", table, { id: `eq.${id}` }).catch(() => undefined);
  }

  private async generateTaskNumber(tenantId: string): Promise<string> {
    const body = await this.call("rpc/generate_task_number", { p_tenant_id: tenantId });
    const n = typeof body === "string" ? body : Array.isArray(body) ? body[0] : body && typeof body === "object" ? (body as Row).generate_task_number : null;
    const value = typeof n === "string" ? n : n && typeof n === "object" ? (n as Row).generate_task_number : null;
    if (typeof value !== "string" || !value.trim()) throw new PhotovateApiError(0, "Photovate: keine Aufgabennummer erhalten", false);
    return value.trim().slice(0, 40);
  }

  private async insert(table: string, values: Row): Promise<string> {
    const rows = await this.request("POST", table, { select: "id" }, values);
    const id = rows[0]?.id;
    if (!isUuid(id)) throw new PhotovateApiError(0, `Photovate ${table}: keine ID in der Antwort`, false);
    return id;
  }

  private async request(method: "GET" | "POST" | "PATCH" | "DELETE", table: string, query: Record<string, string>, body?: Row): Promise<Row[]> {
    const res = await this.send(method, `${table}?${new URLSearchParams(query)}`, body);
    if (method === "DELETE") return [];
    const data: unknown = await res.json();
    if (!Array.isArray(data)) throw new PhotovateApiError(res.status, `Unerwartete Antwort von ${table}`, false);
    return data as Row[];
  }

  private async call(path: string, body: Row): Promise<unknown> {
    const res = await this.send("POST", path, body);
    const text = await res.text();
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }

  private async send(method: string, path: string, body?: Row): Promise<Response> {
    const url = `${this.config.restUrl.replace(/\/+$/, "")}/${path}`;
    let res: Response;
    this.calls++;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: {
          apikey: this.config.anonKey,
          authorization: `Bearer ${this.config.apiToken}`,
          accept: "application/json",
          ...(body ? { "content-type": "application/json" } : {}),
          ...(method === "POST" || method === "PATCH" ? { prefer: "return=representation" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        redirect: "manual",
      });
    } catch (e) {
      throw new PhotovateApiError(0, `Photovate ${path.split("?")[0]}: ${e instanceof Error ? e.message : String(e)}`, true);
    }
    if (res.ok) return res;
    let detail = "";
    try {
      const b = (await res.json()) as { code?: string; message?: string; details?: string; hint?: string };
      detail = [b.code, b.message, b.details].filter(Boolean).join(" ").slice(0, 300);
    } catch {
      /* leer */
    }
    throw new PhotovateApiError(res.status, `Photovate ${path.split("?")[0]}: HTTP ${res.status} ${detail}`.trim(), res.status === 429 || res.status >= 500);
  }
}

export function createPhotovateWriter(env: { PHOTOVATE_REST_URL?: string; PHOTOVATE_ANON_KEY?: string; PHOTOVATE_API_TOKEN?: string }, fetchImpl?: FetchLike): PhotovateWriter {
  return new PhotovateWriter({
    restUrl: env.PHOTOVATE_REST_URL ?? "",
    anonKey: env.PHOTOVATE_ANON_KEY ?? "",
    apiToken: env.PHOTOVATE_API_TOKEN ?? "",
    fetch: fetchImpl,
  });
}
