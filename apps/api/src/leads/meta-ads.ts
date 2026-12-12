import { isValidEmail, normalizeEmail, type ParsedLead } from "@pv/shared";
import { sameSecret } from "./google-ads.js";
import { normalizePhone } from "./landingpage.js";

/**
 * Meta Lead Ads (Facebook/Instagram-Lead-Formulare).
 * Geprüft 2026-12-12 gegen developers.facebook.com:
 * - /docs/graph-api/webhooks/getting-started: GET-Prüfung (hub.mode=subscribe, hub.verify_token, hub.challenge zurückgeben),
 *   POST mit X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(Rohdaten, App-Geheimnis); Antwort 200, sonst Wiederholung
 *   bis 36 h → Dedupe nötig; bis zu 1000 Änderungen je Zustellung.
 * - /docs/graph-api/webhooks/getting-started/webhooks-for-leadgen: object "page", entry[].changes[] mit field "leadgen",
 *   value {leadgen_id, page_id, form_id, adgroup_id, ad_id, created_time}.
 * - /docs/marketing-api/guides/lead-ads/retrieving: GET graph.facebook.com/<version>/<LEADGEN_ID> mit Page-Zugriffstoken
 *   (leads_retrieval) liefert created_time, id, ad_id, form_id, field_data[{name, values[]}]; campaign_id als Anzeigenfeld;
 *   custom_disclaimer_responses für Zusatz-Häkchen (nicht in field_data).
 * Die Benachrichtigung enthält KEINE Personendaten – die holen wir per Graph API.
 */

export const META_MAX_BODY = 512 * 1024;
export const META_LEAD_FIELDS = "created_time,id,ad_id,campaign_id,form_id,field_data,custom_disclaimer_responses";

/** int64-IDs als Text lesen (JSON-Zahlen > 2^53 würden sonst gerundet). */
const INT64_FIELDS = ["id", "leadgen_id", "page_id", "form_id", "adgroup_id", "ad_id"];

export async function hmacSha256Hex(secret: string, data: ArrayBuffer | Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, data));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Prüft X-Hub-Signature-256 gegen ein oder mehrere App-Geheimnisse (Schlüsselwechsel). */
export async function verifyMetaSignature(body: ArrayBuffer | Uint8Array, header: string | null, secrets: string[]): Promise<boolean> {
  const m = /^sha256=([0-9a-f]{64})$/i.exec((header ?? "").trim());
  if (!m || !secrets.length) return false;
  const given = m[1]!.toLowerCase();
  let ok = false;
  for (const s of secrets) if (await sameSecret(await hmacSha256Hex(s, body), given)) ok = true;
  return ok;
}

export interface LeadgenChange {
  leadgenId: string;
  pageId: string | null;
  formId: string | null;
  adId: string | null;
  adgroupId: string | null;
  createdTime: number | null;
}

const idStr = (v: unknown): string | null => {
  if (typeof v === "number" && Number.isSafeInteger(v)) v = String(v);
  return typeof v === "string" && /^\d{1,30}$/.test(v) ? v : null;
};

/** Liest die leadgen-Änderungen aus einer Webhook-Zustellung. null = kein gültiges JSON / kein Page-Objekt. */
export function parseLeadgenNotification(raw: string): LeadgenChange[] | null {
  const pattern = new RegExp(`"(${INT64_FIELDS.join("|")})"(\\s*):(\\s*)(\\d+)`, "g");
  let body: unknown;
  try {
    body = JSON.parse(raw.replace(pattern, '"$1"$2:$3"$4"'));
  } catch {
    return null;
  }
  if (!body || typeof body !== "object") return null;
  const b = body as { object?: unknown; entry?: unknown };
  if (b.object !== "page" || !Array.isArray(b.entry)) return null;
  const out: LeadgenChange[] = [];
  for (const entry of b.entry.slice(0, 1000)) {
    const changes = (entry as { changes?: unknown })?.changes;
    if (!Array.isArray(changes)) continue;
    for (const ch of changes.slice(0, 1000)) {
      const c = ch as { field?: unknown; value?: Record<string, unknown> };
      if (c?.field !== "leadgen" || !c.value || typeof c.value !== "object") continue;
      const leadgenId = idStr(c.value.leadgen_id);
      if (!leadgenId) continue;
      const created = c.value.created_time;
      out.push({
        leadgenId,
        pageId: idStr(c.value.page_id),
        formId: idStr(c.value.form_id),
        adId: idStr(c.value.ad_id),
        adgroupId: idStr(c.value.adgroup_id),
        createdTime: typeof created === "number" ? created : null,
      });
    }
  }
  return out;
}

export interface MetaLead {
  id?: string;
  created_time?: string;
  ad_id?: string;
  campaign_id?: string;
  form_id?: string;
  field_data?: { name?: string; values?: unknown[] }[];
  custom_disclaimer_responses?: { checkbox_key?: string; is_checked?: string }[];
  [key: string]: unknown;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class MetaGraphError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Holt einen Lead per Graph API. Das Token steht nur im Request, wird nie protokolliert oder gespeichert. */
export async function fetchMetaLead(fetchFn: FetchLike, version: string, token: string, leadgenId: string): Promise<MetaLead> {
  const v = /^v\d{1,3}\.\d$/.test(version) ? version : "v27.0";
  const url = `https://graph.facebook.com/${v}/${encodeURIComponent(leadgenId)}?fields=${encodeURIComponent(META_LEAD_FIELDS)}&access_token=${encodeURIComponent(token)}`;
  const res = await fetchFn(url, { redirect: "manual", headers: { accept: "application/json" } });
  const text = await res.text();
  if (!res.ok) {
    // Fehlermeldung von Meta ohne Token weitergeben (nur Code/Typ).
    let detail = "";
    try {
      const e = (JSON.parse(text) as { error?: { code?: number; type?: string } }).error;
      if (e) detail = ` (${e.type ?? ""} ${e.code ?? ""})`.trimEnd();
    } catch {
      /* kein JSON */
    }
    throw new MetaGraphError(`Graph API ${res.status}${detail}`, res.status);
  }
  const lead = JSON.parse(text.replace(new RegExp(`"(${INT64_FIELDS.join("|")})"(\\s*):(\\s*)(\\d+)`, "g"), '"$1"$2:$3"$4"')) as MetaLead;
  if (!lead || typeof lead !== "object") throw new MetaGraphError("Graph API: leere Antwort", 502);
  return lead;
}

const clean = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};

/** Standardfragen der Meta-Formulare; alles andere landet als „Antwort“ in der Benachrichtigung. */
const KNOWN = {
  email: ["email", "work_email"],
  phone: ["phone_number", "phone", "work_phone_number"],
  fullName: ["full_name"],
  firstName: ["first_name"],
  lastName: ["last_name"],
  company: ["company_name"],
  street: ["street_address"],
  postalCode: ["zip_code", "post_code", "postal_code", "zip"],
  city: ["city"],
  country: ["country"],
} as const;
const KNOWN_NAMES = new Set<string>(Object.values(KNOWN).flat());

/** Testtool-Leads von Meta enthalten Platzhalter wie "<test lead: dummy data for email>". */
export function isMetaTestLead(lead: MetaLead): boolean {
  return (lead.field_data ?? []).some((f) => (f.values ?? []).some((v) => typeof v === "string" && /^<test lead/i.test(v.trim())));
}

export function toParsedMetaLead(change: LeadgenChange, lead: MetaLead): ParsedLead {
  const fields = new Map<string, string>();
  const answers: Record<string, string> = {};
  for (const f of (lead.field_data ?? []).slice(0, 100)) {
    const name = clean(f?.name, 200);
    if (!name) continue;
    const value = (f.values ?? []).filter((v): v is string => typeof v === "string").join(", ").trim().slice(0, 2000);
    if (!value) continue;
    fields.set(name.toLowerCase(), value);
    if (!KNOWN_NAMES.has(name.toLowerCase()) && Object.keys(answers).length < 30) answers[name.replace(/_/g, " ")] = value;
  }
  const get = (keys: readonly string[]) => {
    for (const k of keys) if (fields.get(k)) return fields.get(k)!;
    return null;
  };
  let firstName = get(KNOWN.firstName);
  let lastName = get(KNOWN.lastName);
  const fullName = get(KNOWN.fullName);
  if (!firstName && !lastName && fullName) {
    const parts = fullName.split(/\s+/);
    lastName = parts.pop() ?? null;
    firstName = parts.join(" ") || null;
  }
  const emailRaw = get(KNOWN.email);
  const isTest = isMetaTestLead(lead);
  return {
    source: "meta_ads",
    externalLeadId: change.leadgenId,
    formId: clean(lead.form_id, 40) ?? change.formId,
    campaignId: clean(lead.campaign_id, 40),
    adGroupId: change.adgroupId,
    adId: clean(lead.ad_id, 40) ?? change.adId,
    clickId: null,
    clickIdType: null,
    isTest,
    contact: {
      email: emailRaw && isValidEmail(emailRaw) ? normalizeEmail(emailRaw) : null,
      phone: normalizePhone(get(KNOWN.phone)),
      firstName: firstName?.slice(0, 100) ?? null,
      lastName: lastName?.slice(0, 100) ?? null,
      company: get(KNOWN.company)?.slice(0, 200) ?? null,
      street: get(KNOWN.street)?.slice(0, 200) ?? null,
      postalCode: get(KNOWN.postalCode)?.slice(0, 20) ?? null,
      city: get(KNOWN.city)?.slice(0, 100) ?? null,
      country: get(KNOWN.country)?.slice(0, 60) ?? null,
    },
    // Auch angehakte Zusatz-Häkchen (custom_disclaimer_responses) sind KEIN Double-Opt-in → keine Einwilligung.
    marketingConsent: null,
    rawPayload: { notification: change, lead, answers },
  };
}
