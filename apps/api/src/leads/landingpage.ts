import { isValidEmail, normalizeEmail, type ClickIdType, type ParsedLead } from "@pv/shared";

/**
 * Lead-Eingang für eigene Websites/Landingpages (Anfrageformular).
 * Quellenneutral als ParsedLead (source "landingpage"); Speicherung über ingestLead.
 */

export const LANDING_MAX_BODY = 32 * 1024;
export const CLICK_ID_KEYS = ["gclid", "gbraid", "wbraid", "fbclid"] as const;
export const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"] as const;

const str = (v: unknown, max: number): string | null => {
  if (typeof v === "number") v = String(v);
  if (typeof v !== "string") return null;
  const t = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim();
  return t ? t.slice(0, max) : null;
};

/** Telefonnummer nach E.164; deutsche Schreibweise (0170 …, 0049 …) wird umgewandelt. Sonst null. */
export function normalizePhone(v: unknown): string | null {
  const raw = str(v, 40);
  if (!raw) return null;
  let p = raw.replace(/[\s()\-./]/g, "");
  if (p.startsWith("00")) p = `+${p.slice(2)}`;
  else if (p.startsWith("0")) p = `+49${p.slice(1)}`;
  return /^\+[1-9]\d{6,14}$/.test(p) ? p : null;
}

export type LandingParseResult = { ok: true; lead: ParsedLead; newsletter: boolean } | { ok: false; error: string };

export function parseLandingLead(body: Record<string, unknown>, meta: { leadId: string; pageUrl?: string | null }): LandingParseResult {
  const emailRaw = str(body.email, 254);
  if (emailRaw && !isValidEmail(emailRaw)) return { ok: false, error: "invalid_email" };
  const email = emailRaw ? normalizeEmail(emailRaw) : null;
  const phoneRaw = str(body.phone, 40);
  const phone = normalizePhone(phoneRaw);
  if (phoneRaw && !phone) return { ok: false, error: "invalid_phone" };
  if (!email && !phone) return { ok: false, error: "contact_required" };

  const submissionId = str(body.submissionId, 100);
  const externalLeadId = submissionId && /^[\w-]{8,100}$/.test(submissionId) ? submissionId : meta.leadId;

  const answers: Record<string, string> = {};
  if (body.answers && typeof body.answers === "object" && !Array.isArray(body.answers)) {
    for (const [k, v] of Object.entries(body.answers as Record<string, unknown>).slice(0, 30)) {
      const key = str(k, 100);
      const val = str(v, 1000);
      if (key && val) answers[key] = val;
    }
  }

  const tracking = (body.tracking && typeof body.tracking === "object" ? body.tracking : body) as Record<string, unknown>;
  let clickId: string | null = null;
  let clickIdType: ClickIdType | null = null;
  for (const k of CLICK_ID_KEYS) {
    const v = str(tracking[k], 300);
    if (v && /^[\w.~-]+$/.test(v)) {
      clickId = v;
      clickIdType = k;
      break;
    }
  }
  const utm: Record<string, string> = {};
  for (const k of UTM_KEYS) {
    const v = str(tracking[k], 200);
    if (v) utm[k] = v;
  }

  const formName = str(body.formName, 100) ?? str(body.source, 60) ?? "website";
  const pageUrl = str(body.pageUrl, 1000) ?? meta.pageUrl ?? null;
  const message = str(body.message, 5000);
  const contact = {
    email,
    phone,
    firstName: str(body.firstName, 100),
    lastName: str(body.lastName, 100),
    company: str(body.company, 200),
    street: str(body.street, 200),
    postalCode: str(body.postalCode, 20),
    city: str(body.city, 100),
    country: null,
  };
  return {
    ok: true,
    newsletter: body.newsletter === true && email !== null,
    lead: {
      source: "landingpage",
      externalLeadId,
      formId: formName,
      formName,
      campaignId: utm.utm_campaign ?? null,
      clickId,
      clickIdType,
      utm,
      isTest: body.test === true,
      contact,
      // Das Häkchen „Newsletter“ startet nur das Double-Opt-in; der Lead selbst ist KEINE Einwilligung.
      marketingConsent: null,
      rawPayload: { ...contact, message, answers, formName, pageUrl, referrer: str(body.referrer, 1000), clickId, clickIdType, utm, newsletterRequested: body.newsletter === true },
    },
  };
}
