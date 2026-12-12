import type { Brand } from "@pv/shared";
import { ApiError, request } from "../api";
import type { Design } from "./design";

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
  design: unknown;
  html: string | null;
  brand: Brand;
  builtinLogoUrl: string | null;
  companyName: string;
  imagesConfigured: boolean;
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

export const brandApi = {
  get: () => request<{ brand: Brand; defaults: Brand; builtinLogoUrl: string | null; companyName: string }>("/api/admin/brand"),
  save: (brand: Brand) => request<{ brand: Brand }>("/api/admin/brand", { method: "PUT", body: JSON.stringify({ brand }) }),
};

export const assetsApi = {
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
