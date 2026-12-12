import { request } from "../api";
import type { Assets, Design } from "./design";

export interface CampaignListItem {
  id: string;
  name: string;
  subject: string | null;
  status: "draft" | "scheduled" | "sending" | "sent" | "paused" | "cancelled";
  scheduled_at: string | null;
  finished_at: string | null;
  updated_at: string;
  messages: number;
}

export interface CampaignDetail {
  campaign: CampaignListItem & { created_at: string };
  design: Design | null;
  html: string | null;
  assets: Assets;
}

export interface TestResult {
  results: { to: string; status: string; error?: string }[];
}

const base = "/api/admin/campaigns";

export const newsletterApi = {
  list: () => request<{ items: CampaignListItem[] }>(base),
  create: (name: string) => request<{ id: string }>(base, { method: "POST", body: JSON.stringify({ name }) }),
  get: (id: string) => request<CampaignDetail>(`${base}/${encodeURIComponent(id)}`),
  save: (id: string, body: { name: string; subject: string; design: Design; mjml: string; html: string; text: string }) =>
    request<{ ok: true; updated_at: string }>(`${base}/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(body) }),
  duplicate: (id: string) => request<{ id: string }>(`${base}/${encodeURIComponent(id)}/duplicate`, { method: "POST", body: "{}" }),
  remove: (id: string) => request<{ ok: true }>(`${base}/${encodeURIComponent(id)}`, { method: "DELETE" }),
  test: (id: string, to: string[]) =>
    request<TestResult>(`${base}/${encodeURIComponent(id)}/test`, { method: "POST", body: JSON.stringify({ to }) }),
};
