import { ENERGY_PROFILE, type EnergyResult } from "@pv/shared";
import type { Env } from "../env.js";
import { escapeHtml as esc } from "../lib/encoding.js";

const TIER_LABEL: Record<number, string> = { 1: "Besonders wichtig für Sie", 2: "Sinnvolle Ergänzungen", 3: "Optionale Funktionen" };
const level = (v: number | null) => (v === null ? "offen" : v >= 75 ? "sehr hoch" : v >= 50 ? "hoch" : v >= 25 ? "mittel" : "gering");

/**
 * Mail „Ihr persönliches Energiekonzept“ an die anfragende Person (transaktional – sie hat sie angefordert).
 * Enthält nur das kundenseitige Ergebnis, nie den internen Beratungstyp.
 */
export function energyConceptMail(env: Env, firstName: string | null, result: EnergyResult, wantsConsultation: boolean) {
  const base = env.PUBLIC_BASE_URL.replace(/\/+$/, "");
  const company = env.MAIL_FROM_NAME || "Müller systems GmbH";
  const greeting = firstName ? `Hallo ${firstName},` : "Hallo,";
  const intro = `vielen Dank für Ihr Interesse! Hier ist Ihr persönliches Energiekonzept – zusammengestellt aus Ihren Antworten.${
    wantsConsultation ? " Wir melden uns in Kürze für Ihr unverbindliches Beratungsgespräch." : ""
  }`;
  const subject = "Ihr persönliches Energiekonzept";
  const groups = [1, 2, 3].map((t) => ({ tier: t, items: result.recommendations.filter((r) => r.tier === t) })).filter((g) => g.items.length);
  const privacy = env.PRIVACY_POLICY_URL?.trim();

  const text = [
    greeting,
    "",
    intro,
    "",
    "IHR ENERGIEPROFIL",
    ...ENERGY_PROFILE.map((p) => `- ${p.label}: ${level(result.profile[p.id])}`),
    "",
    "EMPFOHLENE ANLAGENFUNKTIONEN",
    ...groups.flatMap((g) => [`${TIER_LABEL[g.tier]}:`, ...g.items.map((r) => `- ${r.title}: ${r.reason}`), ""]),
    "ZUSAMMENFASSUNG",
    result.summary,
    "",
    "Diese Empfehlung beruht allein auf Ihren Angaben und ersetzt keine Planung vor Ort. Konkrete Anlagengrößen, Kosten und Einsparungen ermitteln wir im Beratungsgespräch.",
    "",
    "Viele Grüße",
    company,
    "Hoher Markstein 8 · 97631 Bad Königshofen · www.mueller-systems.eu",
    ...(privacy ? [`Datenschutz: ${privacy}`] : []),
  ].join("\n");

  const bar = (v: number | null) =>
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="background:#ececec;height:10px;padding:0"><div style="width:${v ?? 0}%;height:10px;background:#6FC724"></div></td></tr></table>`;
  const html = `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#404040;font-family:Arial,Helvetica,sans-serif;color:#404040">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 10px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
<tr><td style="background:#353535;padding:24px 28px;border-bottom:6px solid #6FC724">
  <img src="${esc(base)}/f/ek/logo.png" width="150" alt="Müller systems" style="display:block;border:0;margin:0 0 18px">
  <div style="font-family:'Arial Narrow',Arial,sans-serif;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:#ffffff;font-size:14px">Ihr persönliches</div>
  <div style="font-family:'Arial Narrow',Arial,sans-serif;font-weight:bold;text-transform:uppercase;color:#6FC724;font-size:34px;line-height:1">Energiekonzept</div>
</td></tr>
<tr><td style="background:#ffffff;padding:28px">
  <p style="margin:0 0 12px;font-size:16px">${esc(greeting)}</p>
  <p style="margin:0 0 24px;font-size:16px;line-height:1.5">${esc(intro)}</p>
  <h2 style="font-family:'Arial Narrow',Arial,sans-serif;text-transform:uppercase;text-decoration:underline;font-size:20px;margin:0 0 12px">Ihr Energieprofil</h2>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;margin-bottom:24px">
  ${ENERGY_PROFILE.map((p) => `<tr><td style="padding:4px 10px 4px 0;width:42%">${esc(p.label)}</td><td style="padding:4px 0">${bar(result.profile[p.id])}</td><td style="padding:4px 0 4px 10px;width:70px;color:#777;font-size:12px;text-transform:uppercase">${level(result.profile[p.id])}</td></tr>`).join("\n  ")}
  </table>
  <h2 style="font-family:'Arial Narrow',Arial,sans-serif;text-transform:uppercase;text-decoration:underline;font-size:20px;margin:0 0 12px">Empfohlene Anlagenfunktionen</h2>
  ${groups
    .map(
      (g) => `<p style="margin:16px 0 8px;font-size:12px;letter-spacing:1px;text-transform:uppercase;color:#777;font-weight:bold">${TIER_LABEL[g.tier]}</p>
  ${g.items
    .map(
      (r) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 6px"><tr><td style="background:${g.tier === 1 ? "#404040" : "#f4f4f4"};color:${g.tier === 1 ? "#ffffff" : "#404040"};padding:12px 14px">
    <div style="font-weight:bold;text-transform:uppercase;font-size:14px;${g.tier === 1 ? "color:#6FC724;" : ""}">${esc(r.title)}</div>
    <div style="font-size:14px;line-height:1.45;margin-top:3px">${esc(r.reason)}</div></td></tr></table>`,
    )
    .join("\n  ")}`,
    )
    .join("\n  ")}
</td></tr>
<tr><td style="background:#6FC724;padding:24px 28px;color:#2b2b2b">
  <h2 style="font-family:'Arial Narrow',Arial,sans-serif;text-transform:uppercase;text-decoration:underline;font-size:20px;margin:0 0 10px">Ihre persönliche Zusammenfassung</h2>
  <p style="margin:0 0 12px;font-size:15px;line-height:1.55">${esc(result.summary)}</p>
  <p style="margin:0;font-size:12px;line-height:1.45">Diese Empfehlung beruht allein auf Ihren Angaben und ersetzt keine Planung vor Ort. Konkrete Anlagengrößen, Kosten und Einsparungen ermitteln wir im Beratungsgespräch.</p>
</td></tr>
<tr><td style="padding:18px 28px;color:#c9c9c9;font-size:12px;line-height:1.5">
  ${esc(company)} · Hoher Markstein 8 · 97631 Bad Königshofen · www.mueller-systems.eu<br>
  Sie erhalten diese E-Mail, weil Sie Ihr Energiekonzept auf unserer Website angefordert haben.${privacy ? ` <a href="${esc(privacy)}" style="color:#c9c9c9">Datenschutz</a>` : ""}
</td></tr>
</table></td></tr></table></body></html>`;
  return { subject, text, html };
}
