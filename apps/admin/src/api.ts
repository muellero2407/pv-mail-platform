export interface Me {
  user: { email: string; sub: string };
}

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
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok && !(body as { status?: string }).status) {
    throw new ApiError(res.status, body.error ?? res.statusText);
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
