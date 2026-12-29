import type { ParsedLead } from "@pv/shared";
import type { Env } from "../env.js";
import type { MailProvider } from "../mail/mail-provider.js";
import { SendService } from "../mail/send-service.js";

const SOURCE_LABEL: Record<string, string> = { google_ads: "Google Ads", landingpage: "Website", meta_ads: "Meta", whatsapp: "WhatsApp" };

/** Empfänger für Lead-Benachrichtigungen (LEAD_NOTIFY_EMAIL, kommagetrennt). Leer = aus. */
export function notifyRecipients(env: Env): string[] {
  return (env.LEAD_NOTIFY_EMAIL ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s));
}

/**
 * Benachrichtigt das Team über einen neuen (Nicht-Test-)Lead. Fehler werden nur protokolliert –
 * der Lead ist zu diesem Zeitpunkt bereits gespeichert.
 */
export async function notifyTeam(env: Env, provider: MailProvider, lead: ParsedLead): Promise<void> {
  const to = notifyRecipients(env);
  if (!to.length || lead.isTest) return;
  const c = lead.contact;
  const raw = (lead.rawPayload ?? {}) as Record<string, unknown>;
  const name = [c.firstName, c.lastName].filter(Boolean).join(" ") || "(ohne Namen)";
  const rows: [string, string | null | undefined][] = [
    ["Quelle", `${SOURCE_LABEL[lead.source] ?? lead.source}${lead.formName ? ` – ${lead.formName}` : ""}`],
    ["Name", name],
    ["Firma", c.company as string | null],
    ["E-Mail", c.email],
    ["Telefon", c.phone],
    ["Adresse", [c.street, [c.postalCode, c.city].filter(Boolean).join(" ")].filter(Boolean).join(", ") || null],
    ["Nachricht", typeof raw.message === "string" ? raw.message : null],
  ];
  const answers = raw.answers && typeof raw.answers === "object" ? Object.entries(raw.answers as Record<string, string>) : [];
  for (const [k, v] of answers) rows.push([k, v]);
  if (lead.source === "google_ads" && Array.isArray(raw.user_column_data)) {
    for (const col of raw.user_column_data as { column_id?: string; column_name?: string; string_value?: string }[]) {
      if (!col.column_id && col.column_name && col.string_value) rows.push([col.column_name, col.string_value]);
    }
  }
  rows.push(["Kampagne", lead.campaignId ?? (lead.utm?.utm_campaign || null)]);
  rows.push(["Klick-ID", lead.clickId ? `${lead.clickIdType ?? ""} vorhanden` : null]);
  if (typeof raw.pageUrl === "string") rows.push(["Seite", raw.pageUrl]);
  if (raw.newsletterRequested === true) rows.push(["Newsletter", "gewünscht – Bestätigungsmail (Double-Opt-in) wurde verschickt"]);

  const filled = rows.filter(([, v]) => v);
  const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
  const subject = `Neue Anfrage (${SOURCE_LABEL[lead.source] ?? lead.source}): ${name}`.slice(0, 200);
  const text = [`Neue Anfrage über ${SOURCE_LABEL[lead.source] ?? lead.source}`, "", ...filled.map(([k, v]) => `${k}: ${v}`), "", "Hinweis: Eine Anfrage ist keine Newsletter-Einwilligung."].join("\n");
  const html = `<!doctype html><html lang="de"><body style="font-family:Arial,Helvetica,sans-serif;color:#1d2433">
<h2 style="font-size:18px">Neue Anfrage über ${esc(SOURCE_LABEL[lead.source] ?? lead.source)}</h2>
<table cellpadding="6" cellspacing="0" style="border-collapse:collapse;font-size:14px">
${filled.map(([k, v]) => `<tr><td style="color:#5b6475;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="white-space:pre-wrap">${esc(String(v))}</td></tr>`).join("\n")}
</table>
<p style="font-size:12px;color:#5b6475">Eine Anfrage ist keine Newsletter-Einwilligung.</p>
</body></html>`;

  const service = new SendService(env, provider);
  for (const address of to) {
    try {
      const r = await service.sendEmail({ to: address, subject, text, html, kind: "transactional", contactId: null });
      if (r.status !== "sent") console.warn("Lead-Benachrichtigung nicht gesendet:", r.status);
    } catch (err) {
      console.error("Lead-Benachrichtigung fehlgeschlagen:", err instanceof Error ? err.message : String(err));
    }
  }
}
