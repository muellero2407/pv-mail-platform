/**
 * Grobe Einordnung von Geräten/Programmen aus dem User-Agent (Phase 4d-Ausbau).
 * Gespeichert werden NUR diese abgeleiteten Klassen – nie der vollständige User-Agent oder die IP-Adresse.
 */
export type DeviceClass = "mobile" | "tablet" | "desktop" | "unknown";
export type OsClass = "ios" | "android" | "windows" | "macos" | "linux" | "unknown";
export type ClientClass = "apple_mail" | "outlook" | "gmail" | "yahoo" | "thunderbird" | "webmail" | "other" | "unknown";

export interface UaInfo {
  dev: DeviceClass;
  os: OsClass;
  cli: ClientClass;
}

export function classifyUserAgent(uaRaw: string): UaInfo {
  const ua = uaRaw.trim();
  if (!ua) return { dev: "unknown", os: "unknown", cli: "unknown" };
  // Bildproxys der Anbieter: Gerät nicht erkennbar.
  if (/GoogleImageProxy|ggpht\.com/i.test(ua)) return { dev: "unknown", os: "unknown", cli: "gmail" };
  if (/YahooMailProxy|ymailproxy/i.test(ua)) return { dev: "unknown", os: "unknown", cli: "yahoo" };

  const os: OsClass = /iPhone|iPad|iPod|CPU (iPhone )?OS \d/i.test(ua)
    ? "ios"
    : /Android/i.test(ua)
      ? "android"
      : /Windows/i.test(ua)
        ? "windows"
        : /Macintosh|Mac OS X/i.test(ua)
          ? "macos"
          : /Linux|X11|CrOS/i.test(ua)
            ? "linux"
            : "unknown";

  const dev: DeviceClass = /iPad|Tablet/i.test(ua)
    ? "tablet"
    : /iPhone|iPod|Mobi|Windows Phone/i.test(ua)
      ? "mobile"
      : /Android/i.test(ua)
        ? "tablet"
        : os === "windows" || os === "macos" || os === "linux"
          ? "desktop"
          : "unknown";

  let cli: ClientClass = "other";
  if (/Outlook|MSOffice|Microsoft Office|ms-office/i.test(ua)) cli = "outlook";
  else if (/Thunderbird/i.test(ua)) cli = "thunderbird";
  else if (/AppleWebKit/i.test(ua) && (os === "ios" || os === "macos") && !/Safari|Chrome|CriOS|FxiOS|Edg/i.test(ua)) cli = "apple_mail";
  else if (/Chrome|Firefox|Safari|Edg|OPR/i.test(ua)) cli = "webmail";
  return { dev, os, cli };
}

/** Region (z. B. "DE-BY") aus den Cloudflare-Angaben – nur Land und Bundesland. */
export function regionOf(cf: { country?: string; regionCode?: string } | undefined): string | null {
  const c = cf?.country && /^[A-Z]{2}$/.test(cf.country) ? cf.country : null;
  if (!c) return null;
  const r = cf?.regionCode && /^[A-Z0-9]{1,3}$/.test(cf.regionCode) ? cf.regionCode : null;
  return r ? `${c}-${r}` : c;
}
