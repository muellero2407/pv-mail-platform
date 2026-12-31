import type { CrmWriteKind, CrmWriteSettings, Permission } from "@pv/shared";

export interface Account {
  email: string;
  name: string | null;
  role: string;
  roleName: string;
  permissions: Permission[];
  /** Noch keine Benutzer angelegt: alle haben vollen Zugriff. */
  setup: boolean;
}

export interface Me {
  user: { email: string; sub: string };
  account: Account;
}

/** Ereignis für die Oberfläche: eine Aktion wurde wegen fehlender Rechte abgelehnt. */
export const FORBIDDEN_EVENT = "pv-forbidden";

export type TestMailResult =
  | { status: "sent"; messageId: string; providerMessageId: string }
  | { status: "suppressed"; messageId: string; reason: string }
  | { status: "not_subscribed"; messageId: string; contactStatus: string }
  | { status: "failed"; messageId: string; error: string };

export type SuppressionReason = "hard_bounce" | "complaint" | "unsubscribe" | "manual";

export interface Suppression {
  id: string;
  channel: string;
  address: string;
  reason: SuppressionReason;
  source: string | null;
  details: { by?: string; note?: string; [k: string]: unknown };
  created_at: string;
  releasable: boolean;
  /** Eigene Adresse des angemeldeten Nutzers – darf auch nach Abmeldung reaktiviert werden. */
  own: boolean;
}

export interface SuppressionList {
  items: Suppression[];
  total: number;
  limit: number;
  offset: number;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Erklärender Text des Servers (Feld `message`), z. B. Fehlermeldung von Google/Meta. */
    readonly detail?: string,
  ) {
    super(message);
  }
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string; message?: unknown };
  if (res.status === 403 && body.error === "forbidden") window.dispatchEvent(new CustomEvent(FORBIDDEN_EVENT));
  if (!res.ok && !(body as { status?: string }).status) {
    throw new ApiError(res.status, body.error ?? res.statusText, typeof body.message === "string" ? body.message : undefined);
  }
  return body;
}

export const api = {
  me: () => request<Me>("/api/admin/me"),
  health: () => request<{ status: string; db: string; time: string }>("/api/health"),
  sendTestMail: (to: string) =>
    request<TestMailResult>("/api/admin/test-mail", { method: "POST", body: JSON.stringify({ to }) }),
  listSuppressions: (params: { q?: string; reason?: string; offset?: number }) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set("q", params.q);
    if (params.reason) qs.set("reason", params.reason);
    if (params.offset) qs.set("offset", String(params.offset));
    return request<SuppressionList>(`/api/admin/suppressions?${qs}`);
  },
  addSuppression: (address: string, note: string) =>
    request<{ item: Suppression }>("/api/admin/suppressions", { method: "POST", body: JSON.stringify({ address, note }) }),
  releaseSuppression: (id: string) =>
    request<{ ok: true }>(`/api/admin/suppressions/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

// ---------------------------------------------------------------------------
// Photovate
// ---------------------------------------------------------------------------

export interface SyncJob {
  id: string;
  kind: "full" | "incremental";
  status: "running" | "success" | "partial" | "failed";
  stage: "lookups" | "contacts" | "deals" | "finalize" | null;
  records_total: number;
  records_ok: number;
  records_failed: number;
  error: string | null;
  started_at: string;
  finished_at: string | null;
  triggered_by: string | null;
}

export interface CrmStatus {
  configured: boolean;
  jobs: SyncJob[];
  lastFullTotal: number | null;
  stats: {
    contacts: number;
    withEmail: number;
    archived: number;
    deleted: number;
    newsletterFlag: number;
    subscribed: number;
    deals: number;
  } | null;
  lookups: { kind: "deal_status" | "source" | "tag" | "project_type"; id: string; name: string; deals: number | null }[];
}

export interface CrmContactRow {
  id: string;
  photovate_id: string | null;
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  email: string | null;
  phone: string | null;
  postal_code: string | null;
  city: string | null;
  status: string;
  crm_newsletter_flag: number;
  crm_archived: number;
  crm_deleted_at: string | null;
  crm_updated_at: string | null;
  score?: number;
  score_level?: "hot" | "warm" | "cold";
  lifecycle_stage?: string;
}

export type CrmTestResult =
  | { ok: true; ms: number; counts: { dealStatuses: number; sources: number; tags: number; projectTypes: number } }
  | { ok: false; ms?: number; error: string };

export interface SyncStepResult {
  jobId: string | null;
  action: "idle" | "started" | "continued" | "locked";
  status: string | null;
}

export interface GridOperator {
  mastr_id: string;
  name: string;
  street: string | null;
  postal_code: string | null;
  city: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  portal_url: string | null;
  active: number;
  notes: { contact_name: string | null; email: string | null; phone: string | null; portal_url: string | null; notes: string | null } | null;
}

export interface ContactGrid {
  operator: GridOperator | null;
  share: number | null;
  manual: boolean;
  byPlace: boolean;
  inPostalCode: { mastr_id: string; name: string; share: number; units: number }[];
}

export interface ContactDetail {
  contact: {
    id: string;
    photovate_id: string | null;
    first_name: string | null;
    last_name: string | null;
    company: string | null;
    email: string | null;
    phone: string | null;
    street: string | null;
    postal_code: string | null;
    city: string | null;
    status: string;
    source: string | null;
    crm_newsletter_flag: number;
    crm_archived: number;
    crm_deleted_at: string | null;
    created_at: string;
    marketing_basis?: string | null;
    marketing_basis_at?: string | null;
    marketing_basis_by?: string | null;
    energy_type?: string | null;
    energy_type_secondary?: string | null;
    energy_data?: string | null;
    energy_at?: string | null;
    score?: number;
    score_level?: "hot" | "warm" | "cold";
    score_hot_at?: string | null;
    lifecycle_stage?: string;
    first_channel?: string | null;
    first_seen_at?: string | null;
    last_activity_at?: string | null;
    email_type?: string | null;
    phone_type?: string | null;
    enriched_at?: string | null;
    geo_district?: string | null;
    geo_state?: string | null;
    distance_km?: number | null;
    drive_km?: number | null;
    drive_min?: number | null;
  };
  enrichment?: { emailTypo?: string; leadCount?: number; suggestions?: { field: string; value: string; at: string }[] };
  scoring?: { enabled: boolean; windowDays: number; warm: number; hot: number; breakdown: { rule: string; count: number; points: number; last: string }[] };
  grid?: ContactGrid;
  crmTags: string[];
  tags: string[];
  suppression: { reason: string; created_at: string } | null;
  consents: { action: string; method: string | null; source: string | null; occurred_at: string; evidence: string | null; textVersion: string | null }[];
  deals: { deal_number: string | null; amount: number | null; archived: number; crm_created_at: string | null; status_name: string | null; project_type: string | null }[];
  messages: { kind: string; status: string; subject: string | null; sent_at: string | null; created_at: string; error: string | null; opened_at?: string | null; clicked_at?: string | null; campaign_name: string | null }[];
  leads: { source: string; form_name: string | null; campaign_name: string | null; campaign_id: string | null; click_id_type: string | null; is_test: number; received_at: string }[];
  automations?: { automation_id: string; name: string; status: string; started_at: string; finished_at: string | null; next_run_at: string | null; error: string | null; is_test: number }[];
}

export interface Overview {
  contacts: { subscribed: number; pending: number; total: number };
  scoring?: { enabled: boolean; hot: number; warm: number };
  survey?: { nps: number | null; total: number; detractors: number } | null;
  last7Days: { newSubscribers: number; unsubscribed: number; leads: number };
  newLeads: number | null;
  campaigns: {
    drafts: number;
    sending: number;
    scheduled: { id: string; name: string; scheduled_at: string; recipients_total: number | null }[];
    recent: { id: string; name: string; status: string; sent_at: string | null; recipients_total: number | null; sent: number; problems: number; opened?: number; clicked?: number }[];
  };
  suppressions: number;
  lastSync: { status: string; finished_at: string | null; started_at: string } | null;
}

export const overviewApi = {
  get: (leadsSince?: string | null) => request<Overview>(`/api/admin/overview${leadsSince ? `?leadsSince=${encodeURIComponent(leadsSince)}` : ""}`),
};

export const crmApi = {
  contact: (id: string) => request<ContactDetail>(`/api/admin/crm/contacts/${encodeURIComponent(id)}`),
  timeline: (id: string, before?: string | null, limit = 50) =>
    request<TimelinePage>(
      `/api/admin/crm/contacts/${encodeURIComponent(id)}/timeline?limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ""}`,
    ),
  status: () => request<CrmStatus>("/api/admin/crm/status"),
  test: () => requestRaw<CrmTestResult>("/api/admin/crm/test", { method: "POST", body: "{}" }),
  startSync: (kind: "full" | "incremental") =>
    request<SyncStepResult>("/api/admin/crm/sync", { method: "POST", body: JSON.stringify({ kind }) }),
  step: () => request<SyncStepResult>("/api/admin/crm/sync/step", { method: "POST", body: "{}" }),
  contacts: (params: { q?: string; offset?: number; status?: string; scope?: string; level?: string; stage?: string; grid?: string; plz?: string; plants?: string }) => {
    const qs = new URLSearchParams();
    if (params.plants) qs.set("plants", params.plants);
    if (params.grid) qs.set("grid", params.grid);
    if (params.plz) qs.set("plz", params.plz);
    if (params.stage) qs.set("stage", params.stage);
    if (params.level) {
      qs.set("level", params.level);
      qs.set("sort", "score");
    }
    if (params.q) qs.set("q", params.q);
    if (params.status) qs.set("status", params.status);
    if (params.scope) qs.set("scope", params.scope);
    if (params.offset) qs.set("offset", String(params.offset));
    return request<{ items: CrmContactRow[]; total: number }>(`/api/admin/crm/contacts?${qs}`);
  },
};

/** Wie request, aber liefert den Antwortinhalt auch bei Fehlerstatus (z. B. Verbindungstest). */
async function requestRaw<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  if (res.status === 401) throw new ApiError(401, "Nicht angemeldet");
  return (await res.json()) as T;
}

// ---------------------------------------------------------------------------
// HubSpot-Import
// ---------------------------------------------------------------------------

export type ImportAction =
  | "subscribe_new"
  | "subscribe_existing"
  | "already_subscribed"
  | "blocked"
  | "unsubscribe"
  | "bounce"
  | "no_consent_new"
  | "no_consent_existing"
  | "no_consent_skipped";

export interface ImportRowResult {
  line: number;
  action: ImportAction;
  note?: string;
}

export interface ImportChunkResult {
  results: ImportRowResult[];
  counts: Partial<Record<ImportAction, number>>;
  failed?: number;
}

export interface ImportOptions {
  includeNoConsent: boolean;
  /** Nachweis außerhalb von HubSpot → auch „Customer marked confirmed“ wird angemeldet. */
  externalEvidence: string | null;
}

export interface ImportHistoryItem {
  externalEvidence: string | null;
  id: string;
  status: "running" | "success" | "partial" | "failed";
  records_total: number;
  records_failed: number;
  started_at: string;
  finished_at: string | null;
  triggered_by: string | null;
  fileName: string | null;
  counts: Partial<Record<ImportAction | "failed", number>>;
}

export const importApi = {
  preview: (rows: unknown[], opts: ImportOptions) =>
    request<ImportChunkResult>("/api/admin/import/hubspot/preview", { method: "POST", body: JSON.stringify({ rows, ...opts }) }),
  start: (fileName: string, total: number, opts: ImportOptions) =>
    request<{ importId: string }>("/api/admin/import/hubspot/start", {
      method: "POST",
      body: JSON.stringify({ fileName, total, ...opts }),
    }),
  commit: (importId: string, rows: unknown[]) =>
    request<ImportChunkResult>("/api/admin/import/hubspot/commit", { method: "POST", body: JSON.stringify({ importId, rows }) }),
  finish: (importId: string, aborted = false) =>
    request<{ status: string }>("/api/admin/import/hubspot/finish", { method: "POST", body: JSON.stringify({ importId, aborted }) }),
  history: () => request<{ items: ImportHistoryItem[] }>("/api/admin/import/hubspot/history"),
};

// ---------------------------------------------------------------------------
// Rückübertragung nach Photovate (Probelauf)
// ---------------------------------------------------------------------------

export type WritebackCategory = "set_flag" | "clear_flag" | "create" | "review" | "flag_no_consent" | "excluded";

export interface WritebackItem {
  id: string;
  photovate_id: string | null;
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  email: string | null;
  status: string;
  source: string | null;
  crm_newsletter_flag: number;
  writeback_excluded_at: string | null;
  writeback_excluded_by: string | null;
  matches?: { photovate_id: string; name: string }[];
}

export interface WritebackPreview {
  counts: Record<WritebackCategory, number>;
  source: { id: string; name: string } | null;
  sourceName: string;
  list: { items: WritebackItem[]; total: number } | null;
}

export const writebackApi = {
  preview: (category?: WritebackCategory, offset = 0, q = "") => {
    const qs = new URLSearchParams();
    if (category) qs.set("category", category);
    if (offset) qs.set("offset", String(offset));
    if (q) qs.set("q", q);
    return request<WritebackPreview>(`/api/admin/crm/writeback?${qs}`);
  },
  exclude: (ids: string[], excluded: boolean) =>
    request<{ changed: number }>("/api/admin/crm/writeback/exclude", { method: "POST", body: JSON.stringify({ ids, excluded }) }),
  remove: (ids: string[]) =>
    request<{ deleted: number; consentRemoved: number; skipped: number }>("/api/admin/crm/writeback/delete", { method: "POST", body: JSON.stringify({ ids }) }),
};

export interface LeadRow {
  id: string;
  source: string;
  form_id: string | null;
  campaign_id: string | null;
  click_id_type: string | null;
  has_click_id: number;
  is_test: number;
  status: string;
  received_at: string;
  contact_id: string | null;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  contact_status: string | null;
  in_photovate: number | null;
}

export interface LeadSummary {
  source: string;
  leads: number;
  tests: number;
  last_at: string | null;
  last_7d: number;
}

export interface LeadList {
  items: LeadRow[];
  total: number;
  summary: LeadSummary[];
  webhooks: { google_ads: string; meta_ads: string; landingpage: string; form: string; energy?: string; adScript?: string };
}

export type LeadFieldKey = "first_name" | "last_name" | "company" | "email" | "phone" | "street" | "postal_code" | "city";

export interface LeadEnergy {
  wantsConsultation: boolean;
  facts: { label: string; value: string }[];
  profile: { label: string; value: number | null }[];
  recommendations: { tier: 1 | 2 | 3; title: string; reason: string }[];
  summary: string;
}

export interface LeadDetail {
  lead: {
    id: string;
    source: string;
    form_name: string | null;
    campaign_id: string | null;
    campaign_name: string | null;
    click_id_type: string | null;
    utm: Record<string, string>;
    is_test: number;
    received_at: string;
    updated_at: string | null;
    crm_lead_id: string | null;
    fields: Record<LeadFieldKey, string | null>;
    message: string | null;
    interests: string[];
    answers: { question: string; answer: string }[];
    page_url: string | null;
    newsletter_requested: boolean;
    edited: { at: string; by: string } | null;
    energy: LeadEnergy | null;
  };
  contact: { id: string; first_name: string | null; last_name: string | null; company: string | null; email: string | null; phone: string | null; status: string; photovate_id: string | null } | null;
  otherLeads: number;
  writes: { id: string; status: string; last_error: string | null; created_at: string }[];
}

export const leadApi = {
  get: (id: string) => request<LeadDetail>(`/api/admin/leads/${encodeURIComponent(id)}`),
  update: (id: string, body: Partial<Record<LeadFieldKey | "message", string | null>>) =>
    request<{ ok: true; changed: string[]; messageChanged?: boolean; contactUpdated: boolean; contactNote?: string | null }>(`/api/admin/leads/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  remove: (id: string, withContact: boolean) =>
    request<{ ok: true; contactDeleted: boolean; inPhotovate: boolean }>(`/api/admin/leads/${encodeURIComponent(id)}${withContact ? "?contact=1" : ""}`, { method: "DELETE" }),
  list: (opts: { q?: string; tests?: boolean; offset?: number }) => {
    const p = new URLSearchParams();
    if (opts.q) p.set("q", opts.q);
    if (opts.tests) p.set("tests", "1");
    if (opts.offset) p.set("offset", String(opts.offset));
    return request<LeadList>(`/api/admin/leads?${p.toString()}`);
  },
};

// ---------------------------------------------------------------------------
// Schreiben nach Photovate
// ---------------------------------------------------------------------------

export interface CrmWriteEntry {
  id: string;
  kind: CrmWriteKind;
  status: "pending" | "done" | "failed" | "skipped" | "cancelled";
  attempts?: number;
  last_error: string | null;
  result: string;
  created_by: string | null;
  created_at: string;
  done_at: string | null;
  contact_id?: string | null;
  lead_id?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  company?: string | null;
  email?: string | null;
}

export interface CrmWriteOverview {
  configured: boolean;
  settings: CrmWriteSettings;
  sources: { id: string; name: string; deleted: boolean }[];
  leadSourceLabels: Record<string, string>;
  counts: { kind: CrmWriteKind; status: string; n: number }[];
  flagDue: number;
  openLeads: {
    id: string;
    source: string;
    form_name: string | null;
    received_at: string;
    contact_id: string;
    first_name: string | null;
    last_name: string | null;
    company: string | null;
    email: string | null;
    photovate_id: string | null;
    write_status: string | null;
  }[];
  flagSample: { id: string; first_name: string | null; last_name: string | null; company: string | null; email: string | null; status: string; crm_newsletter_flag: number }[];
  log: CrmWriteEntry[];
}

export interface CrmWriteContactInfo {
  configured: boolean;
  target: "contact" | "lead" | null;
  flag: { current: boolean; target: boolean | null };
  writes: CrmWriteEntry[];
}

const post = <T,>(path: string, body: unknown) => request<T>(path, { method: "POST", body: JSON.stringify(body) });

export const crmWriteApi = {
  overview: () => request<CrmWriteOverview>("/api/admin/crm-write"),
  saveSettings: (settings: CrmWriteSettings) =>
    request<{ settings: CrmWriteSettings }>("/api/admin/crm-write/settings", { method: "PUT", body: JSON.stringify(settings) }),
  employees: () => request<{ employees: { id: string; name: string }[] }>("/api/admin/crm-write/employees"),
  contact: (id: string) => request<CrmWriteContactInfo>(`/api/admin/crm-write/contacts/${encodeURIComponent(id)}`),
  transferLead: (leadId: string) => post<{ write: CrmWriteEntry }>(`/api/admin/crm-write/leads/${encodeURIComponent(leadId)}`, { confirm: true }),
  syncFlag: (contactId: string) => post<{ write: CrmWriteEntry }>(`/api/admin/crm-write/contacts/${encodeURIComponent(contactId)}/newsletter`, { confirm: true }),
  note: (contactId: string, text: string) => post<{ write: CrmWriteEntry }>(`/api/admin/crm-write/contacts/${encodeURIComponent(contactId)}/note`, { confirm: true, text }),
  task: (contactId: string, t: { title: string; description: string; dueDays: number; priority: string; assignedTo: string }) =>
    post<{ write: CrmWriteEntry }>(`/api/admin/crm-write/contacts/${encodeURIComponent(contactId)}/task`, { confirm: true, ...t }),
  retry: (id: string) => post<{ write?: CrmWriteEntry }>(`/api/admin/crm-write/writes/${encodeURIComponent(id)}/retry`, {}),
  cancel: (id: string) => post<{ ok: boolean }>(`/api/admin/crm-write/writes/${encodeURIComponent(id)}/cancel`, {}),
};

/** Gemeinsamer Verlauf eines Kontakts (Zeitleiste im Kontaktfenster). */
export type TimelineGroup = "lead" | "email" | "chat" | "web" | "crm" | "consent" | "other";
export interface TimelineItem {
  at: string;
  group: TimelineGroup;
  kind: string;
  title: string;
  detail?: string;
  ref?: { type: "lead" | "campaign" | "automation"; id: string };
  highlight?: boolean;
}
export interface TimelinePage {
  items: TimelineItem[];
  nextBefore: string | null;
}

/** WhatsApp-Postfach (Phase 7). */
export interface WaThread {
  id: string;
  wa_phone: string | null;
  profile_name: string | null;
  contact_id: string | null;
  contact_manual: number;
  last_inbound_at: string | null;
  last_message_at: string | null;
  last_preview: string | null;
  unread: number;
  status: "open" | "done";
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  email: string | null;
  contact_status: string | null;
  photovate_id: string | null;
  windowOpen: boolean;
  windowEndsAt: string | null;
  topic?: string | null;
  assigned_to?: string | null;
  assigned_at?: string | null;
  assigned_by?: string | null;
  consent_status?: "requested" | "granted" | "declined" | "revoked" | null;
  consent_at?: string | null;
  consent_method?: string | null;
  consent_source?: string | null;
  consent_by?: string | null;
}
export interface WaTemplateInfo {
  id: string;
  metaId: string | null;
  name: string;
  language: string;
  category: string | null;
  status: string;
  paramFormat: "NAMED" | "POSITIONAL";
  body: string;
  footer: string | null;
  buttons: string[];
  variables: string[];
  fallbacks: Record<string, string>;
  sendable: boolean;
  rejectedReason: string | null;
  createdBy: string | null;
  createdAt: string;
  syncedAt: string | null;
}
export interface WaTemplateDraftInput {
  name: string;
  category: "UTILITY" | "MARKETING";
  body: string;
  footer: string;
  buttons: string[];
  fallbacks: Record<string, string>;
  title?: string;
}
export interface WaConsentData {
  settings: {
    enabled: boolean;
    checkboxText: string;
    templateName: string;
    yesLabel: string;
    noLabel: string;
    askText: string;
    thanksText: string;
    declinedText: string;
    stopText: string;
    linkText: string;
    businessPhone: string;
  };
  template: WaTemplateInfo | null;
  suggestedTemplate: WaTemplateDraftInput;
  link: string;
  threads: Record<string, number>;
  requests30: Record<string, number>;
  recent: {
    id: string;
    kind: string;
    source: string | null;
    status: string;
    error: string | null;
    created_at: string;
    sent_at: string | null;
    answered_at: string | null;
    contact_id: string | null;
    thread_id: string | null;
    first_name: string | null;
    last_name: string | null;
    company: string | null;
  }[];
  configured: boolean;
}
export interface WaTeamMember {
  email: string;
  name: string | null;
  /** Gerade abwesend bis einschließlich (JJJJ-MM-TT). */
  awayUntil?: string | null;
}
export interface WaIceBreakerItem {
  id?: string;
  text: string;
  reply: string;
  createLead: boolean;
  interest: string | null;
  notify: boolean;
  notifyTo: string;
}
export interface WaIceBreakerData {
  settings: { items: WaIceBreakerItem[]; afterHoursNote: string };
  live: string[] | null;
  liveError: string | null;
  interests: string[];
  suggestions: WaIceBreakerItem[];
  defaultNotify: string[];
}
export interface WaMessage {
  id: string;
  direction: "in" | "out";
  type: string;
  body: string | null;
  status: string;
  error_code: number | null;
  error_title: string | null;
  errorHint: string | null;
  sent_by: string | null;
  created_at: string;
  media_mime?: string | null;
  media_filename?: string | null;
  media_size?: number | null;
  media_status?: string | null;
  mediaKind?: "image" | "video" | "audio" | "document" | null;
  mediaNote?: string | null;
  /** Stand der Übertragung nach Photovate (Notiz), null = nicht übertragen. */
  crm_status?: "pending" | "done" | "failed" | "skipped" | "cancelled" | null;
  crm_done_at?: string | null;
  /** Datei als Photovate-Dokument am Projekt. */
  crm_doc_status?: "pending" | "done" | "failed" | null;
  crm_doc_error?: string | null;
}
export interface WaDeal {
  id: string;
  number: string | null;
  status: string | null;
  projectType: string | null;
  archived: boolean;
  updatedAt: string | null;
}
export interface WaCrmState {
  /** Schalter unter Einstellungen → Photovate. */
  enabled: boolean;
  configured: boolean;
  /** Kontakt ist in Photovate (oder hat einen Photovate-Lead). */
  target: boolean;
  /** Photovate-Projekte des Kontakts (Ziel für Dateien). */
  deals?: WaDeal[];
  docType?: string;
}
export interface WaFile {
  id: string;
  thread_id: string;
  type: string;
  body: string | null;
  media_mime: string | null;
  media_filename: string | null;
  media_size: number | null;
  created_at: string;
  mediaKind: "image" | "video" | "audio" | "document" | null;
}
export interface WaStatus {
  configured: boolean;
  missing: string[];
  webhookUrl: string;
  counts: { threads: number; open: number; unread: number };
  settings?: { messagingAccountId: string | null };
  media?: { bucket: boolean; settings: { retentionDays: number }; files: number; bytes: number };
}
export const whatsappApi = {
  saveSettings: (messagingAccountId: string) =>
    request<{ ok: boolean; settings: { messagingAccountId: string | null } }>("/api/admin/whatsapp/settings", {
      method: "PUT",
      body: JSON.stringify({ messagingAccountId }),
    }),
  status: () => request<WaStatus>("/api/admin/whatsapp/status"),
  test: () =>
    request<{ ok: boolean; templates?: number; approved?: number; wabaIds?: string[]; checks?: { key: string; label: string; ok: boolean | null; detail: string }[] }>(
      "/api/admin/whatsapp/status/test",
      { method: "POST" },
    ),
  subscribe: () => request<{ ok: boolean }>("/api/admin/whatsapp/status/subscribe", { method: "POST", body: JSON.stringify({ confirm: true }) }),
  threads: (filter: string, q: string) =>
    request<{ threads: WaThread[]; configured: boolean; team: WaTeamMember[]; me: string; mineOpen: number }>(`/api/admin/whatsapp/threads?filter=${encodeURIComponent(filter)}&q=${encodeURIComponent(q)}`),
  mediaUrl: (messageId: string, download = false) => `/api/admin/whatsapp/media/${encodeURIComponent(messageId)}${download ? "?download=1" : ""}`,
  saveMediaSettings: (retentionDays: number) =>
    request<{ ok: boolean; settings: { retentionDays: number } }>("/api/admin/whatsapp/media-settings", { method: "PUT", body: JSON.stringify({ retentionDays }) }),
  readRegistration: (threadId: string, messageId: string) =>
    request<{ status: string; contactId: string | null; registration: { see: string } }>(
      `/api/admin/whatsapp/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}/registration`,
      { method: "POST", body: "{}" },
    ),
  thread: (id: string) =>
    request<{ thread: WaThread; messages: WaMessage[]; configured: boolean; mediaBucket?: boolean; canDelete?: boolean; crm?: WaCrmState }>(
      `/api/admin/whatsapp/threads/${encodeURIComponent(id)}`,
    ),
  crmNote: (threadId: string, messageIds: string[], dealId?: string | null) =>
    request<{
      ok: boolean;
      messages: number;
      skipped: number;
      writes: { id: string; status: string; last_error: string | null }[];
      files: { done: number; failed: { id: string; error: string }[]; skipped: number; remaining: number; deal: WaDeal } | null;
    }>(`/api/admin/whatsapp/threads/${encodeURIComponent(threadId)}/crm-note`, {
      method: "POST",
      body: JSON.stringify({ messageIds, confirm: true, ...(dealId ? { dealId } : {}) }),
    }),
  filesZipUrl: (threadId: string) => `/api/admin/whatsapp/threads/${encodeURIComponent(threadId)}/files.zip`,
  deleteThread: (id: string) =>
    request<{ ok: true; messages: number; files: number }>(`/api/admin/whatsapp/threads/${encodeURIComponent(id)}`, { method: "DELETE" }),
  deleteMessage: (threadId: string, messageId: string) =>
    request<{ ok: true }>(`/api/admin/whatsapp/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}`, { method: "DELETE" }),
  reply: (id: string, text: string) =>
    request<{ ok: true }>(`/api/admin/whatsapp/threads/${encodeURIComponent(id)}/reply`, { method: "POST", body: JSON.stringify({ text }) }),
  update: (id: string, body: { contactId?: string | null; status?: "open" | "done"; assignedTo?: string | null }) =>
    request<{ ok: true }>(`/api/admin/whatsapp/threads/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(body) }),
  contact: (id: string) =>
    request<{
      threads: WaThread[];
      files?: WaFile[];
      phone?: string | null;
      consentHistory?: { action: string; method: string | null; source: string | null; consent_text: string | null; occurred_at: string; details: string }[];
    }>(`/api/admin/whatsapp/contacts/${encodeURIComponent(id)}`),
  consent: () => request<WaConsentData>("/api/admin/whatsapp/consent"),
  saveConsent: (settings: WaConsentData["settings"]) =>
    request<{ ok: true; settings: WaConsentData["settings"] }>("/api/admin/whatsapp/consent", { method: "PUT", body: JSON.stringify(settings) }),
  askConsent: (threadId: string, confirm = false) =>
    request<{ ok: true; via: "buttons" | "template" }>(`/api/admin/whatsapp/threads/${encodeURIComponent(threadId)}/consent/ask`, {
      method: "POST",
      body: JSON.stringify({ confirm }),
    }),
  setThreadConsent: (threadId: string, body: { status: "granted" | "revoked"; method?: string; note?: string }) =>
    request<{ ok: true }>(`/api/admin/whatsapp/threads/${encodeURIComponent(threadId)}/consent`, { method: "PUT", body: JSON.stringify(body) }),
  setContactConsent: (contactId: string, body: { status: "granted" | "revoked"; method?: string; note?: string }) =>
    request<{ ok: true; threadId: string }>(`/api/admin/whatsapp/contacts/${encodeURIComponent(contactId)}/consent`, { method: "PUT", body: JSON.stringify(body) }),
  templates: () =>
    request<{ templates: WaTemplateInfo[]; syncedAt: string | null; suggestions: WaTemplateDraftInput[]; configured: boolean }>("/api/admin/whatsapp/templates"),
  syncTemplates: () => request<{ ok: true; total: number; added: number; removed: number }>("/api/admin/whatsapp/templates/sync", { method: "POST", body: "{}" }),
  createTemplate: (d: WaTemplateDraftInput) =>
    request<{ ok: true; template: WaTemplateInfo }>("/api/admin/whatsapp/templates", { method: "POST", body: JSON.stringify(d) }),
  saveTemplateFallbacks: (id: string, fallbacks: Record<string, string>) =>
    request<{ ok: true }>(`/api/admin/whatsapp/templates/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ fallbacks }) }),
  deleteTemplate: (id: string) => request<{ ok: true }>(`/api/admin/whatsapp/templates/${encodeURIComponent(id)}`, { method: "DELETE" }),
  previewTemplate: (id: string, body: { contactId?: string | null; values: Record<string, string> }) =>
    request<{ text: string; values: Record<string, string>; missing: string[] }>(`/api/admin/whatsapp/templates/${encodeURIComponent(id)}/preview`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  sendTemplate: (target: { threadId?: string; contactId?: string }, templateId: string, values: Record<string, string>) =>
    request<{ ok: true; threadId: string }>(
      target.threadId
        ? `/api/admin/whatsapp/threads/${encodeURIComponent(target.threadId)}/template`
        : `/api/admin/whatsapp/contacts/${encodeURIComponent(target.contactId ?? "")}/template`,
      { method: "POST", body: JSON.stringify({ templateId, values, confirm: true }) },
    ),
  iceBreakers: () => request<WaIceBreakerData>("/api/admin/whatsapp/icebreakers"),
  saveIceBreakers: (body: { items: WaIceBreakerItem[]; afterHoursNote: string }) =>
    request<{ ok: true; settings: WaIceBreakerData["settings"] }>("/api/admin/whatsapp/icebreakers", { method: "PUT", body: JSON.stringify(body) }),
};

// ---------- Arbeitsplatz: Heute zu tun, Einrichtung, Schnellsuche ----------
export interface Todos {
  newLeads: { count: number; oldest: string | null };
  whatsappUnread: number;
  registrationsReview: number;
  plantSuggestions: number;
  crmWritesFailed: { count: number; lastError: string | null };
  conversionsFailed: number;
  hotContacts: number;
  detractors: number;
  scheduled: { id: string; name: string; scheduled_at: string; recipients_total: number | null }[];
  running: { id: string; name: string; status: string; abTesting: boolean; decideAt: string | null }[];
  syncProblem: { status: string; finished_at: string | null; started_at: string } | null;
  backupProblem: { at: string; message: string } | null;
  adAccountErrors: { platform: string; name: string | null; last_error: string }[];
  offersToFollowUp: number;
  appointmentsPending?: { count: number; next: string | null };
  orderStatusSuspicious: string[];
}
export type SetupState = "ok" | "wait" | "missing" | "manual";
export interface SetupItem {
  id: string;
  title: string;
  state: SetupState;
  detail: string;
  section: string;
  manual?: boolean;
  essential?: boolean;
}
export interface SearchResult {
  contacts: { id: string; first_name: string | null; last_name: string | null; company: string | null; email: string | null; postal_code: string | null; city: string | null; status: string }[];
  campaigns: { id: string; name: string; status: string; subject: string | null }[];
  automations: { id: string; name: string; status: string }[];
  segments: { id: string; name: string }[];
}
export const workspaceApi = {
  todos: (leadsSince?: string | null) => request<Todos>(`/api/admin/workspace/todos${leadsSince ? `?leadsSince=${encodeURIComponent(leadsSince)}` : ""}`),
  setup: () => request<{ items: SetupItem[] }>("/api/admin/workspace/setup"),
  markSetup: (id: string, done: boolean) =>
    request<{ items: SetupItem[] }>(`/api/admin/workspace/setup/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ done }) }),
  search: (q: string) => request<SearchResult>(`/api/admin/workspace/search?q=${encodeURIComponent(q)}`),
  start: (leadsSince?: string | null) =>
    request<StartTiles>(`/api/admin/workspace/start${leadsSince ? `?leadsSince=${encodeURIComponent(leadsSince)}` : ""}`),
};

export interface StartTiles {
  leads: { id: string; source: string; formName: string | null; receivedAt: string; contactId: string | null; name: string; place: string; isNew: boolean }[];
  leadsNew: number;
  whatsapp: {
    configured: boolean;
    open: number;
    unread: number;
    mine: number;
    threads: { id: string; name: string; preview: string | null; lastMessageAt: string; unread: number; assignedTo: string | null; mine: boolean; topic: string | null }[];
  };
  automationsActive: number;
}
