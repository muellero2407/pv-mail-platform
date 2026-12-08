export interface Me {
  user: { email: string; sub: string };
}

export type TestMailResult =
  | { status: "sent"; messageId: string; providerMessageId: string }
  | { status: "suppressed"; messageId: string; reason: string }
  | { status: "not_subscribed"; messageId: string; contactStatus: string }
  | { status: "failed"; messageId: string; error: string };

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
};
