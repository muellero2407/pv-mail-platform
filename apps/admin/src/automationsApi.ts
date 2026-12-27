import type { AutomationDefinition, AutomationTrigger, TriggerConfig } from "@pv/shared";
import { request } from "./api";

export interface AutomationListItem {
  id: string;
  name: string;
  trigger_type: AutomationTrigger;
  status: "draft" | "active" | "paused" | "archived";
  activated_at: string | null;
  updated_at: string;
  active_runs: number;
  total_runs: number;
}

export interface AutomationEmail {
  id: string;
  name: string;
  subject: string | null;
  has_content: number;
  reached: number;
  opened: number;
  clicked: number;
}

export interface AutomationDetail {
  automation: AutomationListItem & { updated_by: string | null };
  triggerConfig: TriggerConfig;
  definition: AutomationDefinition;
  emails: AutomationEmail[];
  runCounts: Record<string, number>;
  waitingAt: Record<string, number>;
  problems: string[];
  defaultNotify: string[];
}

export interface RunItem {
  id: string;
  status: string;
  current_step: string | null;
  next_run_at: string | null;
  started_at: string;
  finished_at: string | null;
  error: string | null;
  is_test: number;
  contact_id: string | null;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
}

export interface LogItem {
  type: string;
  occurred_at: string;
  data: { stepId?: string; stepType?: string; result?: string; note?: string | null };
}

/** Wie request(), liefert aber den Antwort-Body auch bei Fehlern (für „problems“). */
async function raw<T>(path: string, init?: RequestInit): Promise<{ ok: boolean; status: number; body: T }> {
  const res = await fetch(path, { credentials: "same-origin", ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  return { ok: res.ok, status: res.status, body: (await res.json().catch(() => ({}))) as T };
}

export interface TriggerPreview {
  total: number;
  subscribers: number;
  customers: number;
  months?: { month: string; count: number }[];
  past?: number;
  next?: { day: string; count: number }[];
}

const base = "/api/admin/automations";
const u = (id: string) => `${base}/${encodeURIComponent(id)}`;

export const automationsApi = {
  list: () => request<{ items: AutomationListItem[] }>(base),
  create: (name: string, trigger_type: AutomationTrigger) => request<{ id: string }>(base, { method: "POST", body: JSON.stringify({ name, trigger_type }) }),
  fromTemplate: (templateId: string) => request<{ id: string }>(`${base}/from-template`, { method: "POST", body: JSON.stringify({ templateId }) }),
  get: (id: string) => request<AutomationDetail>(u(id)),
  save: (id: string, body: { name?: string; trigger_type?: AutomationTrigger; trigger_config?: TriggerConfig; definition?: AutomationDefinition }) =>
    request<{ ok: true }>(u(id), { method: "PUT", body: JSON.stringify(body) }),
  newEmail: (id: string, name: string) => request<{ id: string }>(`${u(id)}/emails`, { method: "POST", body: JSON.stringify({ name }) }),
  copyEmailFrom: (id: string, campaignId: string, sourceId: string) =>
    request<{ ok: true }>(`${u(id)}/emails/${encodeURIComponent(campaignId)}/copy-from`, { method: "POST", body: JSON.stringify({ sourceId }) }),
  activate: (id: string) => raw<{ ok?: true; error?: string; problems?: string[] }>(`${u(id)}/activate`, { method: "POST", body: "{}" }),
  pause: (id: string) => request<{ ok: true }>(`${u(id)}/pause`, { method: "POST", body: "{}" }),
  remove: (id: string) => request<{ ok: true; archived: boolean }>(u(id), { method: "DELETE" }),
  runs: (id: string, status?: string) => request<{ items: RunItem[] }>(`${u(id)}/runs${status ? `?status=${status}` : ""}`),
  log: (id: string, runId: string) => request<{ items: LogItem[] }>(`${u(id)}/runs/${encodeURIComponent(runId)}/log`),
  cancelRun: (id: string, runId: string) => request<{ ok: true }>(`${u(id)}/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST", body: "{}" }),
  preview: (type: AutomationTrigger, config: TriggerConfig) =>
    request<{ preview: TriggerPreview | null }>(`${base}/trigger-preview`, { method: "POST", body: JSON.stringify({ type, config }) }),
  test: (id: string, email: string) =>
    raw<{ status?: string; error?: string; problems?: string[]; log?: LogItem[] }>(`${u(id)}/test`, { method: "POST", body: JSON.stringify({ email }) }),
};
