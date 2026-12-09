import { isValidEmail, normalizeEmail, type InboundRequest, type LeadSource, type ParsedLead, type VerifyResult } from "@pv/shared";

/**
 * Google-Ads-Lead-Formular-Webhook.
 * Format laut https://developers.google.com/google-ads/webhook/docs/implementation (geprüft 2026-12-09):
 * JSON mit lead_id, user_column_data[{column_id, column_name?, string_value}], api_version, form_id,
 * campaign_id, google_key, is_test, gcl_id, adgroup_id, creative_id, asset_group_id, lead_stage,
 * lead_submit_time, lead_source. Unbekannte Felder ignorieren. Antwort 200 {} / 4xx kein Retry / 5xx Retry.
 */

export const GOOGLE_ADS_MAX_BODY = 64 * 1024;

/** int64-Felder (form_id, campaign_id …) als Text lesen, damit große IDs nicht gerundet werden. */
const INT64_FIELDS = ["form_id", "campaign_id", "adgroup_id", "creative_id", "asset_group_id"];

export interface GoogleAdsLeadPayload {
  lead_id?: unknown;
  user_column_data?: unknown;
  api_version?: unknown;
  form_id?: unknown;
  campaign_id?: unknown;
  google_key?: unknown;
  is_test?: unknown;
  gcl_id?: unknown;
  adgroup_id?: unknown;
  creative_id?: unknown;
  asset_group_id?: unknown;
  lead_stage?: unknown;
  lead_submit_time?: unknown;
  lead_source?: unknown;
  [key: string]: unknown;
}

export function parseGoogleAdsJson(raw: string): GoogleAdsLeadPayload | null {
  const pattern = new RegExp(`"(${INT64_FIELDS.join("|")})"(\\s*):(\\s*)(-?\\d+)`, "g");
  try {
    const value = JSON.parse(raw.replace(pattern, '"$1"$2:$3"$4"')) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as GoogleAdsLeadPayload) : null;
  } catch {
    return null;
  }
}

/** Vergleich in konstanter Zeit (über SHA-256, damit unterschiedliche Längen nichts verraten). */
export async function sameSecret(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(a)), crypto.subtle.digest("SHA-256", enc.encode(b))]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

const str = (v: unknown, max = 500): string | null => {
  if (typeof v === "number" || typeof v === "bigint") v = String(v);
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};

export function cleanPhone(v: string | null): string | null {
  if (!v) return null;
  const p = v.replace(/[\s()\-./]/g, "");
  return /^\+[1-9]\d{5,14}$/.test(p) ? p : null;
}

export interface GoogleColumn {
  id: string;
  name: string | null;
  value: string;
}

export function columnsOf(payload: GoogleAdsLeadPayload): GoogleColumn[] {
  if (!Array.isArray(payload.user_column_data)) return [];
  const out: GoogleColumn[] = [];
  for (const item of payload.user_column_data.slice(0, 100)) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const value = str(rec.string_value, 2000);
    if (value === null) continue;
    out.push({ id: str(rec.column_id, 100) ?? "", name: str(rec.column_name, 300), value });
  }
  return out;
}

/** Wandelt die Google-Nutzlast in einen quellenneutralen Lead um. Der google_key wird nie gespeichert. */
export function toParsedLead(payload: GoogleAdsLeadPayload): ParsedLead {
  const cols = columnsOf(payload);
  const col = (...ids: string[]) => {
    for (const id of ids) {
      const hit = cols.find((c) => c.id === id);
      if (hit) return hit.value;
    }
    return null;
  };
  let firstName = col("FIRST_NAME");
  let lastName = col("LAST_NAME");
  const fullName = col("FULL_NAME");
  if (!firstName && !lastName && fullName) {
    const parts = fullName.split(/\s+/);
    lastName = parts.length > 1 ? (parts.pop() ?? null) : null;
    firstName = parts.join(" ") || null;
  }
  const emailRaw = col("EMAIL", "WORK_EMAIL");
  const email = emailRaw && isValidEmail(emailRaw) ? normalizeEmail(emailRaw) : null;
  const gclid = str(payload.gcl_id, 300);
  const { google_key: _key, ...withoutKey } = payload;
  return {
    source: "google_ads",
    externalLeadId: str(payload.lead_id, 200),
    formId: str(payload.form_id, 40),
    campaignId: str(payload.campaign_id, 40),
    adGroupId: str(payload.adgroup_id, 40),
    adId: str(payload.creative_id, 40),
    clickId: gclid,
    clickIdType: gclid ? "gclid" : null,
    isTest: payload.is_test === true,
    contact: {
      email,
      phone: cleanPhone(col("PHONE_NUMBER", "WORK_PHONE")),
      firstName: firstName?.slice(0, 100) ?? null,
      lastName: lastName?.slice(0, 100) ?? null,
      company: col("COMPANY_NAME")?.slice(0, 200) ?? null,
      street: col("STREET_ADDRESS")?.slice(0, 200) ?? null,
      postalCode: col("POSTAL_CODE")?.slice(0, 20) ?? null,
      city: col("CITY")?.slice(0, 100) ?? null,
      country: col("COUNTRY")?.slice(0, 60) ?? null,
    },
    // Google-Lead-Formulare liefern keine Newsletter-Einwilligung → Lead ist KEINE Einwilligung.
    marketingConsent: null,
    rawPayload: withoutKey,
  };
}

export class GoogleAdsLeadSource implements LeadSource {
  readonly name = "google_ads";
  constructor(private readonly keys: string[]) {}

  async verifyRequest(request: InboundRequest): Promise<VerifyResult> {
    if (!this.keys.length) return { ok: false, status: 503, reason: "not configured" };
    if (request.rawBody.length > GOOGLE_ADS_MAX_BODY) return { ok: false, status: 413, reason: "payload too large" };
    const payload = parseGoogleAdsJson(request.rawBody);
    if (!payload) return { ok: false, status: 400, reason: "invalid JSON" };
    const key = typeof payload.google_key === "string" ? payload.google_key : "";
    let match = false;
    for (const k of this.keys) if (await sameSecret(key, k)) match = true;
    return match ? { ok: true } : { ok: false, status: 403, reason: "invalid google_key" };
  }

  async parseLead(request: InboundRequest): Promise<ParsedLead[]> {
    const payload = parseGoogleAdsJson(request.rawBody);
    if (!payload) return [];
    return [toParsedLead(payload)];
  }
}
