import type { AbConfig, AbState, AbVariantResult, Brand, CustomField, PersonalData, SegmentDefinition } from "@pv/shared";
import { ApiError, request } from "../api";
import type { Block, Design } from "./design";

export interface CampaignListItem {
  id: string;
  name: string;
  subject: string | null;
  status: "draft" | "scheduled" | "sending" | "sent" | "paused" | "cancelled";
  scheduled_at: string | null;
  finished_at: string | null;
  updated_at: string;
  messages: number;
  reached?: number;
  opened?: number;
  clicked?: number;
  segment_name?: string | null;
  project_types?: string[];
}

export interface CampaignDetail {
  campaign: CampaignListItem & {
    created_at: string;
    segment_id: string | null;
    brand_id?: string | null;
    recipients_total?: number | null;
    scheduled_by?: string | null;
    send_error?: string | null;
    ab_config?: AbConfig | null;
    ab_state?: AbState | null;
  };
  projectTypes?: { id: string; name: string }[];
  queueConfigured?: boolean;
  interests?: string[];
  automation?: { id: string; name: string; status: string } | null;
  brandTemplate?: { id: string; name: string };
  brandTemplates?: { id: string; name: string; isDefault: boolean }[];
  design: unknown;
  html: string | null;
  brand: Brand;
  builtinLogoUrl: string | null;
  companyName: string;
  imagesConfigured: boolean;
}

export interface AbInfo {
  config: AbConfig;
  state: AbState;
  subjectA: string | null;
  live: { a: AbVariantResult; b: AbVariantResult };
}

export interface CampaignStats {
  reached: number;
  bounced: number;
  complained: number;
  opened: number;
  autoOpenedOnly: number;
  clicked: number;
  scannerOnly: number;
  unsubscribed: number;
  links: { idx: number; url: string; label: string | null; interest: string | null; clicks: number; uniqueClicks: number; autoClicks: number }[];
  interests: { interest: string; contacts: number }[];
  firstOpenAt: string | null;
  lastActivityAt: string | null;
  tracked?: boolean;
  devices?: Breakdown[];
  os?: Breakdown[];
  clients?: Breakdown[];
  regions?: Breakdown[];
  providers?: { key: string; sent: number; opened: number; clicked: number }[];
  timeline?: { start: string | null; opens: number[]; clicks: number[]; laterOpens: number; laterClicks: number };
  impact?: CampaignImpact;
}

export interface PersonRow {
  message_id: string;
  contact_id: string | null;
  email: string;
  status: string;
  sent_at: string | null;
  opened_at: string | null;
  clicked_at: string | null;
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  phone: string | null;
  postal_code: string | null;
  city: string | null;
  contact_status: string | null;
  links: number[];
}

export interface Breakdown {
  key: string;
  opens: number;
  clicks: number;
}

export interface CampaignImpact {
  leads: number;
  projects: number;
  orders: number;
  orderAmount: number;
}

export interface Insights {
  campaigns: { id: string; name: string; sent_at: string | null; reached: number; opened: number; clicked: number; unsubscribed: number; bounced: number; impact: CampaignImpact }[];
  heat: { opens: number[][]; clicks: number[][]; since: string };
  topics: { interest: string; clicks: number; contacts: number }[];
}

export interface AttributionSettings {
  orderStatusIds: string[];
  leadDays: number;
  dealDays: number;
}

export interface TestResult {
  results: { to: string; status: string; error?: string }[];
}

export interface AssetItem {
  id: string;
  url: string;
  name: string | null;
  width: number | null;
  height: number | null;
  created_at: string;
}

const base = "/api/admin/campaigns";

export interface PreviewPerson {
  id: string;
  name: string;
  data: PersonalData;
}

export const newsletterApi = {
  previewPeople: (id: string, opts: { q?: string; random?: boolean }) =>
    request<{ scope: "recipients" | "contacts"; items: PreviewPerson[] }>(
      `${base}/${encodeURIComponent(id)}/preview-people?${new URLSearchParams({ ...(opts.q ? { q: opts.q } : {}), ...(opts.random ? { random: "1" } : {}) })}`,
    ),
  audienceCheck: (id: string, audiences: Record<string, SegmentDefinition>, contactId?: string) =>
    request<{ scope: "recipients" | "contacts"; total: number; counts: Record<string, number>; visible?: Record<string, boolean> }>(
      `${base}/${encodeURIComponent(id)}/audience-check`,
      { method: "POST", body: JSON.stringify({ audiences, contactId }) },
    ),
  placeholderCoverage: (id: string, keys: string[]) =>
    request<{ scope: "recipients" | "contacts"; total: number; missing: Record<string, number> }>(
      `${base}/${encodeURIComponent(id)}/placeholder-coverage?keys=${encodeURIComponent(keys.join(","))}`,
    ),
  list: () => request<{ items: CampaignListItem[]; projectTypes?: { id: string; name: string }[] }>(base),
  setProjectTypes: (id: string, ids: string[]) =>
    request<{ ok: true; project_types: string[] }>(`${base}/${encodeURIComponent(id)}/project-types`, { method: "PUT", body: JSON.stringify({ ids }) }),
  create: (name: string) => request<{ id: string }>(base, { method: "POST", body: JSON.stringify({ name }) }),
  get: (id: string) => request<CampaignDetail>(`${base}/${encodeURIComponent(id)}`),
  setBrand: (id: string, brand_id: string | null) => request<{ ok: true }>(`${base}/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ brand_id }) }),
  save: (id: string, body: { name: string; subject: string; design: Design; mjml: string; html: string; text: string; ab?: AbConfig | null; html_b?: string | null }) =>
    request<{ ok: true; updated_at: string }>(`${base}/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(body) }),
  duplicate: (id: string) => request<{ id: string }>(`${base}/${encodeURIComponent(id)}/duplicate`, { method: "POST", body: "{}" }),
  remove: (id: string) => request<{ ok: true }>(`${base}/${encodeURIComponent(id)}`, { method: "DELETE" }),
  people: (id: string, filter: string) => request<{ truncated: boolean; items: PersonRow[] }>(`${base}/${encodeURIComponent(id)}/people?filter=${encodeURIComponent(filter)}`),
  insights: () => request<Insights>(`${base}/insights`),
  attribution: () => request<{ settings: AttributionSettings; statuses: { id: string; name: string }[] }>(`${base}/attribution`),
  saveAttribution: (s: AttributionSettings) => request<{ settings: AttributionSettings }>(`${base}/attribution`, { method: "PUT", body: JSON.stringify(s) }),
  stats: (id: string) => request<{ stats: CampaignStats; ab?: AbInfo | null }>(`${base}/${encodeURIComponent(id)}/stats`),
  decideAb: (id: string, winner: "a" | "b") =>
    request<{ ok: true; state: AbState }>(`${base}/${encodeURIComponent(id)}/ab/decide`, { method: "POST", body: JSON.stringify({ winner }) }),
  test: (id: string, to: string[]) =>
    request<TestResult>(`${base}/${encodeURIComponent(id)}/test`, { method: "POST", body: JSON.stringify({ to }) }),
};

export interface BrandTemplateItem {
  id: string;
  name: string;
  brand: Brand;
}
export interface BrandOverview {
  brand: Brand;
  templates: { defaultId: string; items: BrandTemplateItem[] };
  drafts: Record<string, number>;
  presets: Record<string, { label: string; brand: Brand }>;
  defaults: Brand;
  builtinLogoUrl: string | null;
  companyName: string;
}

export const brandApi = {
  get: () => request<BrandOverview>("/api/admin/brand"),
  create: (body: { name: string; from?: string; preset?: string }) => request<{ id: string }>("/api/admin/brand/templates", { method: "POST", body: JSON.stringify(body) }),
  update: (id: string, body: { name?: string; brand?: Brand }) =>
    request<BrandTemplateItem>(`/api/admin/brand/templates/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(body) }),
  setDefault: (id: string) => request<{ ok: true }>(`/api/admin/brand/templates/${encodeURIComponent(id)}/default`, { method: "POST", body: "{}" }),
  remove: (id: string) => request<{ ok: true }>(`/api/admin/brand/templates/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

export interface SavedBlockItem {
  id: string;
  name: string;
  blocks: Block[];
  createdAt: string;
  createdBy: string;
}
export const savedBlocksApi = {
  list: () => request<{ items: SavedBlockItem[] }>("/api/admin/saved-blocks"),
  create: (name: string, blocks: Block[]) => request<{ item: SavedBlockItem }>("/api/admin/saved-blocks", { method: "POST", body: JSON.stringify({ name, blocks }) }),
  rename: (id: string, name: string) => request<{ item: SavedBlockItem }>(`/api/admin/saved-blocks/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ name }) }),
  remove: (id: string) => request<{ ok: true }>(`/api/admin/saved-blocks/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

export const assetsApi = {
  /** Löschen; bei Nutzung kommt { error, drafts, sent, brand } zurück. */
  async remove(id: string, force = false): Promise<{ ok: true } | { error: string; drafts?: number; sent?: number; brand?: boolean; savedBlock?: boolean; blog?: boolean }> {
    const res = await fetch(`/api/admin/assets/${encodeURIComponent(id)}${force ? "?force=1" : ""}`, { method: "DELETE", credentials: "same-origin" });
    const body = (await res.json().catch(() => ({}))) as { ok?: true; error?: string; drafts?: number; sent?: number; brand?: boolean; savedBlock?: boolean; blog?: boolean };
    if (res.ok) return { ok: true };
    if (res.status === 409 && body.error) return { error: body.error, drafts: body.drafts, sent: body.sent, brand: body.brand, savedBlock: body.savedBlock, blog: body.blog };
    throw new ApiError(res.status, body.error ?? res.statusText);
  },
  list: () => request<{ configured: boolean; items: AssetItem[] }>("/api/admin/assets"),
  async upload(blob: Blob, meta: { name: string; width: number; height: number; kind?: "image" | "logo" | "video_thumbnail" }) {
    const res = await fetch("/api/admin/assets", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "content-type": blob.type,
        "x-pv-upload": "1",
        "x-image-width": String(meta.width),
        "x-image-height": String(meta.height),
        "x-asset-name": encodeURIComponent(meta.name.slice(0, 120)),
        "x-asset-kind": meta.kind ?? "image",
      },
      body: blob,
    });
    const body = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
    if (!res.ok || !body.url) throw new ApiError(res.status, body.error ?? res.statusText);
    return { url: body.url };
  },
  async videoThumbnail(url: string) {
    const res = await fetch(`/api/admin/assets/video-thumbnail?url=${encodeURIComponent(url)}`, { credentials: "same-origin" });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new ApiError(res.status, body.error ?? res.statusText);
    }
    return { blob: await res.blob(), url: res.headers.get("x-video-url") ?? url, title: decodeURIComponent(res.headers.get("x-video-title") ?? "") };
  },
};

export interface SegmentOption {
  id: string;
  name: string;
}
export type SegmentOptions = Record<"contact_type" | "crm_tag" | "tag" | "deal_status" | "project_type" | "source" | "lead_source" | "score_level" | "lifecycle_stage" | "first_channel" | "active_within" | "email_type" | "energy_type" | "phone_type" | "distance" | "drive_time" | "district" | "in_segment", SegmentOption[]> & {
  /** Eigene Felder (Einstellungen → Eigene Felder); Auswahlwerte stehen unter "cf:<ID>". */
  customFields?: CustomField[];
  [cf: `cf:${string}`]: SegmentOption[] | undefined;
};
export interface SegmentAnalysis {
  all: number;
  total: number;
  /** Je Zeile (erst Regeln, dann Gruppen): erfüllen diese Zeile / übrig nach dieser Zeile (nur bei „alle“). */
  items: { alone: number; after: number | null }[];
  sample: (SegmentPreview["sample"][number] & { checks: boolean[] | null })[];
}
export interface SegmentListItem {
  id: string;
  name: string;
  definition: SegmentDefinition;
  updated_at: string;
  campaigns: number;
  count: number | null;
}
export interface SegmentPreview {
  count: number;
  allSubscribers: number;
  sample: { id: string; email: string; first_name: string | null; last_name: string | null; company: string | null; postal_code: string | null; city: string | null }[];
}

export const segmentsApi = {
  options: () => request<SegmentOptions>("/api/admin/segments/options"),
  list: () => request<{ items: SegmentListItem[]; allSubscribers: number }>("/api/admin/segments"),
  get: (id: string) => request<{ id: string; name: string; definition: SegmentDefinition }>(`/api/admin/segments/${encodeURIComponent(id)}`),
  preview: (definition: SegmentDefinition) => request<SegmentPreview>("/api/admin/segments/preview", { method: "POST", body: JSON.stringify({ definition }) }),
  analyze: (definition: SegmentDefinition, id: string | null) =>
    request<SegmentAnalysis>("/api/admin/segments/analyze", { method: "POST", body: JSON.stringify({ definition, id }) }),
  values: (field: string, values: string[]) =>
    request<{ counts?: Record<string, number>; range?: { min: number | string | null; max: number | string | null; withValue: number } }>("/api/admin/segments/values", {
      method: "POST",
      body: JSON.stringify({ field, values }),
    }),
  create: (name: string, definition: SegmentDefinition) => request<{ id: string }>("/api/admin/segments", { method: "POST", body: JSON.stringify({ name, definition }) }),
  save: (id: string, name: string, definition: SegmentDefinition) =>
    request<{ ok: true }>(`/api/admin/segments/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ name, definition }) }),
  remove: (id: string) => request<{ ok: true }>(`/api/admin/segments/${encodeURIComponent(id)}`, { method: "DELETE" }),
  campaignRecipients: (campaignId: string) =>
    request<CampaignRecipients>(`/api/admin/campaigns/${encodeURIComponent(campaignId)}/recipients`),
  setCampaignTopic: (campaignId: string, topicId: string | null) =>
    request<{ ok: true }>(`/api/admin/campaigns/${encodeURIComponent(campaignId)}/topic`, { method: "PUT", body: JSON.stringify({ topicId }) }),
  setIncludeCustomers: (campaignId: string, enabled: boolean) =>
    request<{ ok: true }>(`/api/admin/campaigns/${encodeURIComponent(campaignId)}/include-customers`, { method: "PUT", body: JSON.stringify({ enabled }) }),
  setCampaignSegment: (campaignId: string, segmentId: string | null) =>
    request<{ ok: true }>(`/api/admin/campaigns/${encodeURIComponent(campaignId)}`, { method: "PUT", body: JSON.stringify({ segment_id: segmentId }) }),
};

export interface CampaignRecipients {
  segment: { id: string; name: string } | null;
  count: number;
  subscribers?: number;
  customers?: number;
  includeCustomers?: boolean;
  /** Wegen Einstellungen der Empfänger (Thema abgewählt, seltener, Pause) diesmal nicht dabei. */
  excludedByPreferences?: number;
  topicId?: string | null;
  topics?: { id: string; name: string }[];
}
