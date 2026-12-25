/**
 * WhatsApp Cloud API – Senden (nur Admin-Worker, Token WHATSAPP_ACCESS_TOKEN).
 * Geprüft 2026-12-25 (developers.facebook.com, Send messages / Mark as read / Template management):
 *  POST /<PHONE_NUMBER_ID>/messages {messaging_product:"whatsapp", recipient_type:"individual", to, type:"text", text:{body}}
 *  POST /<PHONE_NUMBER_ID>/messages {messaging_product:"whatsapp", status:"read", message_id}
 *  GET  /<WABA_ID>/message_templates?fields=name,language,status,category
 * Die Antwort bestätigt nur die Annahme; Zustellung kommt per Status-Webhook.
 */
import type { Env } from "../env.js";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class WhatsAppError extends Error {
  constructor(
    message: string,
    readonly code: number | null,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface WhatsAppConfig {
  token: string;
  phoneNumberId: string;
  businessAccountId: string | null;
  version: string;
}

export function whatsAppConfig(env: Env): WhatsAppConfig | null {
  const token = (env.WHATSAPP_ACCESS_TOKEN ?? "").trim();
  const phoneNumberId = (env.WHATSAPP_PHONE_NUMBER_ID ?? "").trim();
  if (!token || !/^\d{5,30}$/.test(phoneNumberId)) return null;
  const waba = (env.WHATSAPP_BUSINESS_ACCOUNT_ID ?? "").trim();
  return {
    token,
    phoneNumberId,
    businessAccountId: /^\d{5,30}$/.test(waba) ? waba : null,
    version: (env.WHATSAPP_GRAPH_VERSION ?? env.META_GRAPH_VERSION ?? "v27.0").trim(),
  };
}

export class WhatsAppClient {
  constructor(
    private readonly cfg: WhatsAppConfig,
    private readonly fetchFn: FetchLike = (i, init) => fetch(i, init),
  ) {}

  private async call<T>(path: string, init: RequestInit): Promise<T> {
    const res = await this.fetchFn(`https://graph.facebook.com/${this.cfg.version}/${path}`, {
      ...init,
      redirect: "manual",
      headers: { authorization: `Bearer ${this.cfg.token}`, "content-type": "application/json", ...(init.headers ?? {}) },
    });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    try {
      data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      /* keine JSON-Antwort */
    }
    if (!res.ok) {
      const err = (data.error ?? {}) as { message?: string; code?: number; error_data?: { details?: string } };
      throw new WhatsAppError(err.error_data?.details || err.message || `HTTP ${res.status}`, typeof err.code === "number" ? err.code : null, res.status);
    }
    return data as T;
  }

  /** Freie Textnachricht (nur im 24-Stunden-Fenster). Liefert die wamid. */
  async sendText(toE164: string, body: string): Promise<string> {
    const r = await this.call<{ messages?: { id?: string }[] }>(`${this.cfg.phoneNumberId}/messages`, {
      method: "POST",
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: toE164, type: "text", text: { preview_url: true, body } }),
    });
    const id = r.messages?.[0]?.id;
    if (!id) throw new WhatsAppError("Antwort ohne Nachrichtenkennung", null, 502);
    return id;
  }

  async markRead(wamid: string): Promise<void> {
    await this.call(`${this.cfg.phoneNumberId}/messages`, {
      method: "POST",
      body: JSON.stringify({ messaging_product: "whatsapp", status: "read", message_id: wamid }),
    });
  }

  /** Verbindungsprüfung und Vorlagenliste (braucht WHATSAPP_BUSINESS_ACCOUNT_ID). */
  async listTemplates(): Promise<{ name: string; language: string; status: string; category: string }[]> {
    if (!this.cfg.businessAccountId) throw new WhatsAppError("WHATSAPP_BUSINESS_ACCOUNT_ID fehlt", null, 400);
    const r = await this.call<{ data?: { name?: string; language?: string; status?: string; category?: string }[] }>(
      `${this.cfg.businessAccountId}/message_templates?fields=name,language,status,category&limit=100`,
      { method: "GET" },
    );
    return (r.data ?? []).map((t) => ({ name: String(t.name ?? ""), language: String(t.language ?? ""), status: String(t.status ?? ""), category: String(t.category ?? "") }));
  }
}
