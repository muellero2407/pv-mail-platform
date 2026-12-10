import { LOGO_HEIGHT, LOGO_WIDTH } from "../brand/logo.js";
import type { Env } from "../env.js";

/**
 * Standard-Einwilligungstext für das Newsletter-Formular.
 * VORSCHLAG – vor dem Livegang rechtlich prüfen lassen. Änderungen am Text erhalten
 * eine neue Version, damit im Protokoll nachvollziehbar bleibt, welchem Wortlaut zugestimmt wurde.
 */
// 2026-12-10: um Auswertung von Öffnungen und Klicks ergänzt (Wunsch des Nutzers). Frühere Fassung 2026-12-09 ohne diesen Satz.
export const CONSENT_TEXT_VERSION = "2026-12-10";

export function consentText(env: Env): string {
  const custom = env.NEWSLETTER_CONSENT_TEXT?.trim();
  if (custom) return custom;
  const company = env.MAIL_FROM_NAME || "uns";
  return (
    `Ja, ich möchte den Newsletter der ${company} per E-Mail erhalten – mit Informationen zu Photovoltaik, ` +
    `Stromspeichern, Wallboxen und Wärmepumpen, Angeboten und Veranstaltungen. ` +
    `Ich bin einverstanden, dass das Öffnen der Newsletter und Klicks auf Links personenbezogen ausgewertet werden, ` +
    `um die Inhalte an meine Interessen anzupassen. ` +
    `Meine Einwilligung kann ich jederzeit widerrufen, z. B. über den Abmeldelink in jedem Newsletter.`
  );
}

/** Version des tatsächlich verwendeten Textes (eigener Text → Hash-Kürzel). */
export async function consentTextVersion(env: Env): Promise<string> {
  const custom = env.NEWSLETTER_CONSENT_TEXT?.trim();
  if (!custom) return CONSENT_TEXT_VERSION;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(custom));
  return `custom-${[...new Uint8Array(hash)].slice(0, 6).map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export function doiMail(env: Env, confirmUrl: string, firstName: string | null) {
  const company = env.MAIL_FROM_NAME || "Newsletter";
  const greeting = firstName ? `Hallo ${firstName},` : "Hallo,";
  const privacy = env.PRIVACY_POLICY_URL?.trim();
  const logoUrl = `${env.PUBLIC_BASE_URL.replace(/\/+$/, "")}/f/logo.png`;
  const subject = `Bitte bestätigen Sie Ihre Newsletter-Anmeldung`;
  const text = [
    greeting,
    "",
    `vielen Dank für Ihr Interesse am Newsletter der ${company}.`,
    "Bitte bestätigen Sie Ihre Anmeldung mit einem Klick auf diesen Link:",
    "",
    confirmUrl,
    "",
    "Der Link ist 7 Tage gültig. Erst nach der Bestätigung erhalten Sie unseren Newsletter.",
    "Falls Sie sich nicht angemeldet haben, ignorieren Sie diese E-Mail einfach – Sie erhalten dann keine weiteren Nachrichten.",
    ...(privacy ? ["", `Datenschutz: ${privacy}`] : []),
    "",
    company,
  ].join("\n");
  const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
  const html = `<!doctype html><html lang="de"><body style="margin:0;background:#f5f6f8;font-family:Arial,Helvetica,sans-serif;color:#1d2433">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:12px">
<tr><td style="padding:32px">
<img src="${esc(logoUrl)}" width="${Math.round(LOGO_WIDTH / 2)}" height="${Math.round(LOGO_HEIGHT / 2)}" alt="Müller systems" style="display:block;border:0;margin:0 0 24px">
<p style="margin:0 0 16px">${esc(greeting)}</p>
<p style="margin:0 0 16px">vielen Dank für Ihr Interesse am Newsletter der ${esc(company)}. Bitte bestätigen Sie Ihre Anmeldung:</p>
<p style="margin:24px 0"><a href="${esc(confirmUrl)}" style="background:#1d4ed8;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;display:inline-block">Anmeldung bestätigen</a></p>
<p style="margin:0 0 16px;font-size:13px;color:#5b6475">Der Link ist 7 Tage gültig. Erst nach der Bestätigung erhalten Sie unseren Newsletter.
Falls Sie sich nicht angemeldet haben, ignorieren Sie diese E-Mail einfach.</p>
${privacy ? `<p style="margin:0;font-size:12px"><a href="${esc(privacy)}" style="color:#5b6475">Datenschutzerklärung</a></p>` : ""}
</td></tr></table>
<p style="font-size:12px;color:#5b6475">${esc(company)}</p>
</td></tr></table></body></html>`;
  return { subject, text, html };
}
