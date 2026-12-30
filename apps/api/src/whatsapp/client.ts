/**
 * WhatsApp Cloud API – Senden (nur Admin-Worker, Token WHATSAPP_ACCESS_TOKEN).
 * Geprüft 2026-12-25 (developers.facebook.com, Send messages / Mark as read / Template management):
 *  POST /<PHONE_NUMBER_ID>/messages {messaging_product:"whatsapp", recipient_type:"individual", to, type:"text", text:{body}, messaging_account_id?}
 *       messaging_account_id (Body): Messaging-Konto, über das gesendet/abgerechnet wird – nötig, wenn das Token
 *       mehrere Messaging-Konten auf der Nummer erreicht (Meta „account model evolution“, Phase 1 optional).
 *  POST /<PHONE_NUMBER_ID>/messages {messaging_product:"whatsapp", status:"read", message_id}
 *  GET  /<WABA_ID>/message_templates?fields=name,language,status,category
 *  GET  /debug_token?input_token=… (Rechte und freigegebene Konten des Tokens, für die Verbindungsprüfung)
 *  GET  /<PHONE_NUMBER_ID>?fields=display_phone_number,verified_name,quality_rating
 *  GET  /<PHONE_NUMBER_ID>?fields=health_status → {health_status:{can_send_message, entities[{entity_type, id, can_send_message,
 *       additional_info?, errors?[{error_code, error_description, possible_solution}]}]}} (AVAILABLE|LIMITED|BLOCKED; Doku „Health status“)
 *  GET  /<WABA_ID>?fields=name,ownership_type,account_review_status,business_verification_status (ownership_type CLIENT_OWNED|ON_BEHALF_OF|SELF)
 *  GET  /<MESSAGING_ACCOUNT_ID>?fields=primary_funding_id (fehlt = keine Zahlungsmethode; Messaging-Konto-ID = WABA-ID)
 *  GET  /<WABA_ID>/subscribed_apps  → {data:[{whatsapp_business_api_data:{id,name,link}}]}
 *  POST /<WABA_ID>/subscribed_apps  → {success:true} (App bekommt die Webhooks dieses Kontos)
 *  GET  /<PHONE_NUMBER_ID>?fields=conversational_automation → {conversational_automation:{prompts[], commands[]}}
 *  POST /<PHONE_NUMBER_ID>/conversational_automation {prompts[], commands[]} → {success:true}
 *       (Eisbrecher: max. 4 × 80 Zeichen, Befehle: max. 30; geprüft 2026-12-29)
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
  /** Messaging-Konto, über das gesendet und abgerechnet wird (neues Meta-Kontomodell); null = Meta wählt aus dem Token. */
  messagingAccountId?: string | null;
  version: string;
}

const SETTINGS_KEY = "whatsapp";

export interface WhatsAppSettings {
  messagingAccountId: string | null;
}

export function normalizeMessagingAccountId(v: unknown): string | null {
  const s = String(v ?? "").trim();
  return /^\d{5,30}$/.test(s) ? s : null;
}

export async function loadWhatsAppSettings(db: D1Database): Promise<WhatsAppSettings> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(SETTINGS_KEY).first<{ value: string }>();
  let raw: Record<string, unknown> = {};
  try {
    raw = row ? (JSON.parse(row.value) as Record<string, unknown>) : {};
  } catch {
    raw = {};
  }
  return { messagingAccountId: normalizeMessagingAccountId(raw.messagingAccountId) };
}

export async function saveWhatsAppSettings(db: D1Database, s: WhatsAppSettings, by: string, now: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .bind(SETTINGS_KEY, JSON.stringify(s), now, by)
    .run();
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
      const err = (data.error ?? {}) as { message?: string; code?: number; error_subcode?: number; fbtrace_id?: string; error_data?: { details?: string } };
      // Code, Subcode und fbtrace_id mitschreiben: nötig für die Fehlersuche und den Meta-Support (keine Personendaten).
      const extra = [
        typeof err.code === "number" ? `Code ${err.code}` : "",
        typeof err.error_subcode === "number" ? `Subcode ${err.error_subcode}` : "",
        err.fbtrace_id ? `fbtrace_id ${String(err.fbtrace_id).slice(0, 60)}` : "",
      ].filter(Boolean);
      const text = err.error_data?.details || err.message || `HTTP ${res.status}`;
      throw new WhatsAppError(extra.length ? `${text} (${extra.join(", ")})` : text, typeof err.code === "number" ? err.code : null, res.status);
    }
    return data as T;
  }

  /** Freie Textnachricht (nur im 24-Stunden-Fenster). Liefert die wamid. */
  async sendText(toE164: string, body: string): Promise<string> {
    const r = await this.call<{ messages?: { id?: string }[] }>(`${this.cfg.phoneNumberId}/messages`, {
      method: "POST",
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: toE164,
        type: "text",
        text: { preview_url: true, body },
        ...(this.cfg.messagingAccountId ? { messaging_account_id: this.cfg.messagingAccountId } : {}),
      }),
    });
    const id = r.messages?.[0]?.id;
    if (!id) throw new WhatsAppError("Antwort ohne Nachrichtenkennung", null, 502);
    return id;
  }

  /**
   * Vorlage senden (auch außerhalb des 24-Stunden-Fensters, kostenpflichtig je zugestellter Nachricht).
   * Meta: type "template", template {name, language {code}, components [{type "body", parameters [{type "text", text, parameter_name?}]}]}.
   * Schnellantwort-Knöpfe ohne eigene Nutzlast: Meta liefert beim Antippen den Knopftext (button.text/payload).
   */
  async sendTemplate(toE164: string, name: string, language: string, params: { name: string | null; text: string }[]): Promise<string> {
    const components = params.length
      ? [{ type: "body", parameters: params.map((p) => (p.name ? { type: "text", parameter_name: p.name, text: p.text } : { type: "text", text: p.text })) }]
      : [];
    const r = await this.call<{ messages?: { id?: string }[] }>(`${this.cfg.phoneNumberId}/messages`, {
      method: "POST",
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: toE164,
        type: "template",
        template: { name, language: { code: language }, ...(components.length ? { components } : {}) },
        ...(this.cfg.messagingAccountId ? { messaging_account_id: this.cfg.messagingAccountId } : {}),
      }),
    });
    const id = r.messages?.[0]?.id;
    if (!id) throw new WhatsAppError("Antwort ohne Nachrichtenkennung", null, 502);
    return id;
  }

  /**
   * Nachricht mit bis zu 3 Antwort-Knöpfen (nur im 24-Stunden-Fenster).
   * Meta: type "interactive", interactive {type "button", body {text}, action {buttons [{type "reply", reply {id, title ≤ 20}}]}}.
   */
  async sendButtons(toE164: string, body: string, buttons: { id: string; title: string }[]): Promise<string> {
    const r = await this.call<{ messages?: { id?: string }[] }>(`${this.cfg.phoneNumberId}/messages`, {
      method: "POST",
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: toE164,
        type: "interactive",
        interactive: {
          type: "button",
          body: { text: body.slice(0, 1024) },
          action: { buttons: buttons.slice(0, 3).map((b) => ({ type: "reply", reply: { id: b.id.slice(0, 256), title: b.title.slice(0, 20) } })) },
        },
        ...(this.cfg.messagingAccountId ? { messaging_account_id: this.cfg.messagingAccountId } : {}),
      }),
    });
    const id = r.messages?.[0]?.id;
    if (!id) throw new WhatsAppError("Antwort ohne Nachrichtenkennung", null, 502);
    return id;
  }

  /** Alle Vorlagen mit Inhalt (GET /<WABA>/message_templates, bis zu 5 Seiten à 100). */
  async listTemplatesFull(): Promise<MetaTemplate[]> {
    if (!this.cfg.businessAccountId) throw new WhatsAppError("WHATSAPP_BUSINESS_ACCOUNT_ID fehlt", null, 400);
    const out: MetaTemplate[] = [];
    let after: string | null = null;
    for (let page = 0; page < 5; page++) {
      const q = `fields=id,name,language,status,category,components,rejected_reason,parameter_format&limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}`;
      const r: { data?: MetaTemplate[]; paging?: { cursors?: { after?: string }; next?: string } } = await this.call(
        `${this.cfg.businessAccountId}/message_templates?${q}`,
        { method: "GET" },
      );
      out.push(...(r.data ?? []));
      after = r.paging?.next && r.paging.cursors?.after ? r.paging.cursors.after : null;
      if (!after) break;
    }
    return out;
  }

  /** Vorlage zur Prüfung einreichen (POST /<WABA>/message_templates). */
  async createTemplate(def: {
    name: string;
    language: string;
    category: string;
    body: string;
    bodyExamples: { name: string; example: string }[];
    footer: string;
    buttons: string[];
  }): Promise<{ id: string; status: string; category: string }> {
    if (!this.cfg.businessAccountId) throw new WhatsAppError("WHATSAPP_BUSINESS_ACCOUNT_ID fehlt", null, 400);
    const components: Record<string, unknown>[] = [
      {
        type: "BODY",
        text: def.body,
        ...(def.bodyExamples.length ? { example: { body_text_named_params: def.bodyExamples.map((e) => ({ param_name: e.name, example: e.example })) } } : {}),
      },
    ];
    if (def.footer) components.push({ type: "FOOTER", text: def.footer });
    if (def.buttons.length) components.push({ type: "BUTTONS", buttons: def.buttons.map((text) => ({ type: "QUICK_REPLY", text })) });
    const r = await this.call<{ id?: string; status?: string; category?: string }>(`${this.cfg.businessAccountId}/message_templates`, {
      method: "POST",
      body: JSON.stringify({ name: def.name, language: def.language, category: def.category, parameter_format: "NAMED", components }),
    });
    if (!r.id) throw new WhatsAppError("Meta hat keine Vorlagen-Kennung geliefert", null, 502);
    return { id: String(r.id), status: String(r.status ?? "PENDING"), category: String(r.category ?? def.category) };
  }

  /** Vorlage löschen (DELETE /<WABA>/message_templates?name=…&hsm_id=…). */
  async deleteTemplate(name: string, metaId: string | null): Promise<void> {
    if (!this.cfg.businessAccountId) throw new WhatsAppError("WHATSAPP_BUSINESS_ACCOUNT_ID fehlt", null, 400);
    const q = `name=${encodeURIComponent(name)}${metaId ? `&hsm_id=${encodeURIComponent(metaId)}` : ""}`;
    await this.call(`${this.cfg.businessAccountId}/message_templates?${q}`, { method: "DELETE" });
  }

  /** Aktuelle Eisbrecher und Befehle der Nummer. */
  async getConversationalAutomation(): Promise<{ prompts: string[]; commands: { command_name: string; command_description: string }[] }> {
    const r = await this.call<{ conversational_automation?: { prompts?: unknown; commands?: unknown } }>(
      `${this.cfg.phoneNumberId}?fields=conversational_automation`,
      { method: "GET" },
    );
    const ca = r.conversational_automation ?? {};
    const prompts = Array.isArray(ca.prompts) ? ca.prompts.filter((x): x is string => typeof x === "string") : [];
    const commands = Array.isArray(ca.commands)
      ? (ca.commands as { command_name?: unknown; command_description?: unknown }[])
          .filter((x) => typeof x?.command_name === "string")
          .map((x) => ({ command_name: String(x.command_name), command_description: String(x.command_description ?? "") }))
      : [];
    return { prompts, commands };
  }

  /**
   * Eisbrecher setzen. Befehle werden unverändert mitgeschickt (Verhalten bei fehlendem Feld ist bei Meta nicht dokumentiert).
   */
  async setIceBreakers(prompts: string[]): Promise<void> {
    const current = await this.getConversationalAutomation();
    const r = await this.call<{ success?: boolean }>(`${this.cfg.phoneNumberId}/conversational_automation`, {
      method: "POST",
      body: JSON.stringify({ prompts, commands: current.commands }),
    });
    if (r.success !== true) throw new WhatsAppError("Meta hat die Eisbrecher nicht bestätigt", null, 502);
  }

  /** Download-Adresse einer Datei (gilt 5 Minuten). Meta: GET /<MEDIA_ID>?phone_number_id=… */
  async getMedia(mediaId: string): Promise<{ url: string; mime: string | null; size: number | null; sha256: string | null }> {
    const r = await this.call<{ url?: unknown; mime_type?: unknown; file_size?: unknown; sha256?: unknown }>(
      `${encodeURIComponent(mediaId)}?phone_number_id=${encodeURIComponent(this.cfg.phoneNumberId)}`,
      { method: "GET" },
    );
    const url = typeof r.url === "string" ? r.url : "";
    if (!url.startsWith("https://")) throw new WhatsAppError("Meta hat keine Download-Adresse geliefert", null, 502);
    const size = Number(r.file_size);
    return {
      url,
      mime: typeof r.mime_type === "string" ? r.mime_type : null,
      size: Number.isFinite(size) && size >= 0 ? size : null,
      sha256: typeof r.sha256 === "string" ? r.sha256 : null,
    };
  }

  /** Datei von der Download-Adresse holen (mit Token, laut Meta Pflicht). Abbruch über maxBytes. */
  async downloadMedia(url: string, maxBytes: number): Promise<{ bytes: Uint8Array; contentType: string | null } | { tooLarge: true }> {
    if (!url.startsWith("https://")) throw new WhatsAppError("Ungültige Download-Adresse", null, 400);
    const res = await this.fetchFn(url, { method: "GET", redirect: "manual", headers: { authorization: `Bearer ${this.cfg.token}` } });
    if (!res.ok) throw new WhatsAppError(`Download fehlgeschlagen (HTTP ${res.status})`, null, res.status);
    const len = Number(res.headers.get("content-length"));
    if (Number.isFinite(len) && len > maxBytes) {
      await res.body?.cancel();
      return { tooLarge: true };
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) return { tooLarge: true };
    return { bytes: buf, contentType: res.headers.get("content-type") };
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

  /**
   * Verbindungsprüfung in Einzelschritten (liest nur, sendet nichts). Gibt nie das Token zurück.
   * wabaIds = WhatsApp-Konten, für die das Token laut Meta freigegeben ist (aus granular_scopes).
   */
  /** Apps, die die Webhooks des WhatsApp-Kontos bekommen. */
  async subscribedApps(): Promise<{ id: string; name: string }[]> {
    if (!this.cfg.businessAccountId) throw new WhatsAppError("WHATSAPP_BUSINESS_ACCOUNT_ID fehlt", null, 400);
    const r = await this.call<{ data?: { whatsapp_business_api_data?: { id?: string; name?: string } }[] }>(`${this.cfg.businessAccountId}/subscribed_apps`, {
      method: "GET",
    });
    return (r.data ?? []).map((x) => ({ id: String(x.whatsapp_business_api_data?.id ?? ""), name: String(x.whatsapp_business_api_data?.name ?? "") }));
  }

  /** Meldet die App des Tokens beim WhatsApp-Konto für Webhooks an (ändert nichts an anderen Apps). */
  async subscribeApp(): Promise<boolean> {
    if (!this.cfg.businessAccountId) throw new WhatsAppError("WHATSAPP_BUSINESS_ACCOUNT_ID fehlt", null, 400);
    const r = await this.call<{ success?: boolean }>(`${this.cfg.businessAccountId}/subscribed_apps`, { method: "POST" });
    return r.success === true;
  }

  async diagnose(): Promise<{ checks: DiagnoseCheck[]; wabaIds: string[]; templates?: number; approved?: number; subscribed?: boolean }> {
    const checks: DiagnoseCheck[] = [];
    let wabaIds: string[] = [];
    let appId: string | null = null;
    const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
    try {
      const r = await this.call<{ data?: { app_id?: string; is_valid?: boolean; type?: string; scopes?: string[]; granular_scopes?: { scope?: string; target_ids?: string[] }[] } }>(
        `debug_token?input_token=${encodeURIComponent(this.cfg.token)}`,
        { method: "GET" },
      );
      const d = r.data ?? {};
      appId = d.app_id ? String(d.app_id) : null;
      const scopes = (d.scopes ?? []).filter((x) => /whatsapp|business_management/.test(x));
      const ids = new Set<string>();
      for (const g of d.granular_scopes ?? []) if (/^whatsapp_business_/.test(g.scope ?? "")) for (const t of g.target_ids ?? []) ids.add(String(t));
      wabaIds = [...ids];
      const missing = ["whatsapp_business_management", "whatsapp_business_messaging"].filter((x) => !scopes.includes(x));
      checks.push({
        key: "token",
        label: "Token",
        ok: d.is_valid !== false && missing.length === 0,
        detail:
          (d.is_valid === false ? "ungültig. " : "gültig. ") +
          (scopes.length ? `Rechte: ${scopes.join(", ")}.` : "Keine WhatsApp-Rechte.") +
          (missing.length ? ` Es fehlt: ${missing.join(", ")}.` : "") +
          (wabaIds.length ? ` Freigegebene WhatsApp-Konten: ${wabaIds.join(", ")}.` : ""),
      });
    } catch (e) {
      checks.push({ key: "token", label: "Token", ok: null, detail: `nicht prüfbar (${msg(e)})` });
    }
    try {
      const p = await this.call<{ display_phone_number?: string; verified_name?: string; quality_rating?: string }>(
        `${this.cfg.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`,
        { method: "GET" },
      );
      checks.push({
        key: "phone",
        label: "Telefonnummer",
        ok: true,
        detail: `${p.display_phone_number ?? "?"} · ${p.verified_name ?? "?"} · Qualität ${p.quality_rating ?? "?"} (ID ${this.cfg.phoneNumberId})`,
      });
    } catch (e) {
      checks.push({ key: "phone", label: "Telefonnummer", ok: false, detail: `ID ${this.cfg.phoneNumberId}: ${msg(e)}` });
    }
    const waba = this.cfg.businessAccountId;
    let templates: number | undefined;
    let approved: number | undefined;
    try {
      const t = await this.listTemplates();
      templates = t.length;
      approved = t.filter((x) => x.status === "APPROVED").length;
      checks.push({ key: "waba", label: "WhatsApp-Konto", ok: true, detail: `ID ${waba}: ${templates} Vorlage(n), davon ${approved} freigegeben.` });
    } catch (e) {
      const hint = waba && wabaIds.length && !wabaIds.includes(waba) ? ` Das Token ist für ${wabaIds.join(", ")} freigegeben, nicht für ${waba}.` : "";
      checks.push({ key: "waba", label: "WhatsApp-Konto", ok: false, detail: `ID ${waba ?? "fehlt"}: ${msg(e)}${hint}` });
    }
    let subscribed: boolean | undefined;
    if (waba) {
      try {
        const apps = await this.subscribedApps();
        subscribed = appId ? apps.some((a) => a.id === appId) : undefined;
        const names = apps.map((a) => a.name || a.id).join(", ") || "keine";
        checks.push({
          key: "webhook",
          label: "Webhook-Abo",
          ok: subscribed ?? null,
          detail:
            subscribed === true
              ? `Unsere App bekommt die Nachrichten dieses Kontos (angemeldete Apps: ${names}).`
              : subscribed === false
                ? `Unsere App ist beim WhatsApp-Konto noch nicht angemeldet (angemeldete Apps: ${names}).`
                : `Angemeldete Apps: ${names}.`,
        });
      } catch (e) {
        checks.push({ key: "webhook", label: "Webhook-Abo", ok: null, detail: `nicht prüfbar (${msg(e)})` });
      }
    }
    // Darf gesendet werden? Metas „Health status“ nennt je Ebene (Nummer, Konto, Portfolio, App) den Grund.
    try {
      type Ent = { entity_type?: string; id?: string; can_send_message?: string; additional_info?: string[]; errors?: { error_code?: number; error_description?: string; possible_solution?: string }[] };
      const r = await this.call<{ health_status?: { can_send_message?: string; entities?: Ent[] } }>(`${this.cfg.phoneNumberId}?fields=health_status`, { method: "GET" });
      const h = r.health_status;
      if (!h?.can_send_message) {
        checks.push({ key: "health", label: "Senden erlaubt", ok: null, detail: "Meta hat keinen Status geliefert." });
      } else {
        const label: Record<string, string> = { PHONE_NUMBER: "Nummer", WABA: "Messaging-Konto", BUSINESS: "Portfolio", APP: "App" };
        const state: Record<string, string> = { AVAILABLE: "frei", LIMITED: "eingeschränkt", BLOCKED: "gesperrt" };
        const parts = (h.entities ?? []).map((e) => {
          const head = `${label[e.entity_type ?? ""] ?? e.entity_type ?? "?"}${e.id ? ` ${e.id}` : ""}: ${state[e.can_send_message ?? ""] ?? e.can_send_message ?? "?"}`;
          const errs = (e.errors ?? []).map((x) => `Fehler ${x.error_code ?? "?"}: ${x.error_description ?? ""}${x.possible_solution ? ` – Lösung laut Meta: ${x.possible_solution}` : ""}`);
          const info = (e.additional_info ?? []).map((x) => `Hinweis: ${x}`);
          return [head, ...errs, ...info].join(" · ");
        });
        checks.push({
          key: "health",
          label: "Senden erlaubt",
          ok: h.can_send_message === "AVAILABLE" ? true : h.can_send_message === "BLOCKED" ? false : null,
          detail: `Gesamt: ${state[h.can_send_message] ?? h.can_send_message}. ${parts.join(" | ")}`.slice(0, 1500),
        });
      }
    } catch (e) {
      checks.push({ key: "health", label: "Senden erlaubt", ok: null, detail: `nicht prüfbar (${msg(e)})` });
    }
    if (waba) {
      try {
        const r = await this.call<{ name?: string; ownership_type?: string; account_review_status?: string; business_verification_status?: string }>(
          `${waba}?fields=name,ownership_type,account_review_status,business_verification_status`,
          { method: "GET" },
        );
        const own: Record<string, string> = {
          SELF: "eigenes Konto",
          CLIENT_OWNED: "gehört Ihnen, von einem Partner mitbetreut",
          ON_BEHALF_OF: "von einem Partner IM AUFTRAG geführt (dann darf oft nur dessen App senden)",
        };
        checks.push({
          key: "owner",
          label: "Eigentum & Prüfung",
          ok: r.ownership_type === "ON_BEHALF_OF" || r.account_review_status === "REJECTED" ? false : r.ownership_type ? true : null,
          detail: [
            r.name ? `„${r.name}“` : null,
            `Eigentum: ${r.ownership_type ? (own[r.ownership_type] ?? r.ownership_type) : "nicht angegeben"}`,
            `Kontoprüfung: ${r.account_review_status ?? "?"}`,
            `Unternehmensverifizierung: ${r.business_verification_status ?? "?"}`,
          ]
            .filter(Boolean)
            .join(" · "),
        });
      } catch (e) {
        checks.push({ key: "owner", label: "Eigentum & Prüfung", ok: null, detail: `nicht prüfbar (${msg(e)})` });
      }
    }
    const accountId = this.cfg.messagingAccountId || waba;
    if (accountId) {
      try {
        const r = await this.call<{ primary_funding_id?: string }>(`${accountId}?fields=primary_funding_id`, { method: "GET" });
        checks.push({
          key: "funding",
          label: "Zahlungsmethode",
          ok: !!r.primary_funding_id,
          detail: r.primary_funding_id
            ? `Messaging-Konto ${accountId}: Zahlungsmethode hinterlegt.`
            : `Messaging-Konto ${accountId}: keine Zahlungsmethode bei Meta aktiv.`,
        });
      } catch (e) {
        checks.push({ key: "funding", label: "Zahlungsmethode", ok: null, detail: `nicht prüfbar (${msg(e)})` });
      }
    }
    return { checks, wabaIds, templates, approved, subscribed };
  }
}

export interface MetaTemplate {
  id?: string;
  name?: string;
  language?: string;
  status?: string;
  category?: string;
  rejected_reason?: string;
  parameter_format?: string;
  components?: { type?: string; format?: string; text?: string; buttons?: { type?: string; text?: string; url?: string }[] }[];
}

export interface DiagnoseCheck {
  key: "token" | "phone" | "waba" | "webhook" | "health" | "owner" | "funding";
  label: string;
  /** null = nicht prüfbar */
  ok: boolean | null;
  detail: string;
}
