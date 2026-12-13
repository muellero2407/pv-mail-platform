/**
 * Markenvorlage (CI) für Newsletter – Typ und Prüfung, gemeinsam für API und Admin.
 * Vorgaben aus dem CI-Handbuch der Müller systems GmbH (Dezember 2023):
 * Energiegrün #6FC724 (Pantone 368 C), Dunkelgrau #404040 (Pantone 432 C), Schwarz, Weiß.
 * Überschriften im Handbuch: fett, schmal, Großbuchstaben → E-Mail-taugliche Annäherung mit Arial Narrow.
 */

export const FONT_CHOICES = {
  lato: "Lato, Tahoma, Geneva, sans-serif",
  arial: "Arial, Helvetica, sans-serif",
  "arial-narrow": "'Arial Narrow', 'Roboto Condensed', Arial, sans-serif",
  helvetica: "Helvetica, Arial, sans-serif",
  verdana: "Verdana, Geneva, sans-serif",
  tahoma: "Tahoma, Geneva, sans-serif",
  trebuchet: "'Trebuchet MS', Arial, sans-serif",
  georgia: "Georgia, 'Times New Roman', serif",
} as const;
export type FontChoice = keyof typeof FONT_CHOICES;
/** Schriften, die als Webfont mitgeliefert werden (vom eigenen Worker, nicht von Google). */
export const WEB_FONTS: Partial<Record<FontChoice, { name: string; weights: number[] }>> = { lato: { name: "Lato", weights: [400, 700] } };

/** Soziale Netzwerke mit eigenem Symbol (/f/social/<name>-<light|dark>.png). */
export const SOCIAL_NETWORKS = ["facebook", "instagram", "youtube", "tiktok", "xing"] as const;
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number];
export const SOCIAL_LABEL: Record<SocialNetwork, string> = { facebook: "Facebook", instagram: "Instagram", youtube: "YouTube", tiktok: "TikTok", xing: "XING" };

export interface Brand {
  primaryColor: string;
  textColor: string;
  headingColor: string;
  background: string;
  contentBackground: string;
  buttonTextColor: string;
  font: FontChoice;
  headingFont: FontChoice;
  headingUppercase: boolean;
  buttonRadius: number;
  /** null = eingebautes Logo (/f/logo.png); sonst ein hochgeladenes Bild (/f/img/…). */
  logoUrl: string | null;
  logoWidth: number;
  /** Hintergrund des Kopfbereichs mit dem Logo. */
  headerBackground: string;
  /** Grüne Linie unter dem Logo. */
  headerDivider: boolean;
  /** Fußzeile (Firma, Anschrift, Kontakt). Der Abmeldelink wird immer automatisch angehängt. */
  footer: string;
  footerBackground: string;
  footerTextColor: string;
  /** Optionales Zeichen/Logo über der Fußzeile (hochgeladenes Bild). */
  footerLogoUrl: string | null;
  footerLogoWidth: number;
  /** Links zu den eigenen Profilen (nur https). Leer = nicht anzeigen. */
  social: Partial<Record<SocialNetwork, string>>;
  /** Zusätzliche Farben, die im Editor angeboten werden. */
  palette: string[];
}

export const DEFAULT_BRAND: Brand = {
  primaryColor: "#6FC724",
  textColor: "#404040",
  headingColor: "#404040",
  background: "#F2F2F2",
  contentBackground: "#FFFFFF",
  buttonTextColor: "#FFFFFF",
  font: "arial",
  headingFont: "arial-narrow",
  headingUppercase: true,
  buttonRadius: 4,
  logoUrl: null,
  logoWidth: 220,
  headerBackground: "#FFFFFF",
  headerDivider: true,
  footer: "Müller systems GmbH\n[Anschrift ergänzen] · info@mueller-systems.eu\nSie erhalten diesen Newsletter, weil Sie ihn bei uns abonniert haben.",
  footerBackground: "#F2F2F2",
  footerTextColor: "#6B6B6B",
  footerLogoUrl: null,
  footerLogoWidth: 100,
  social: {},
  palette: ["#6FC724", "#404040", "#000000", "#FFFFFF"],
};

const HEX = /^#[0-9a-f]{6}$/i;

/** Prüft und ergänzt eine (Teil-)Markenvorlage. Unbekannte oder ungültige Werte fallen auf die Vorgabe zurück. */
export function normalizeBrand(input: unknown, publicBaseUrl: string | undefined): Brand {
  const v = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const color = (k: keyof Brand) => (typeof v[k] === "string" && HEX.test(v[k] as string) ? (v[k] as string).toUpperCase() : (DEFAULT_BRAND[k] as string));
  const font = (k: "font" | "headingFont"): FontChoice => (typeof v[k] === "string" && v[k] in FONT_CHOICES ? (v[k] as FontChoice) : DEFAULT_BRAND[k]);
  const num = (k: "buttonRadius" | "logoWidth" | "footerLogoWidth", min: number, max: number) => {
    const n = Number(v[k]);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : (DEFAULT_BRAND[k] as number);
  };
  const base = (publicBaseUrl ?? "").replace(/\/+$/, "");
  const ownImage = (x: unknown): string | null => (typeof x === "string" && base && x.startsWith(`${base}/f/img/`) && /^[\w./:-]+$/.test(x) ? x : null);
  const logo = ownImage(v.logoUrl);
  const social: Partial<Record<SocialNetwork, string>> = {};
  const rawSocial = (v.social && typeof v.social === "object" ? v.social : {}) as Record<string, unknown>;
  for (const n of SOCIAL_NETWORKS) {
    const u = rawSocial[n];
    if (typeof u === "string" && /^https:\/\/[^\s"'<>]{3,300}$/.test(u.trim())) social[n] = u.trim();
  }
  const palette = Array.isArray(v.palette)
    ? [...new Set(v.palette.filter((p): p is string => typeof p === "string" && HEX.test(p)).map((p) => p.toUpperCase()))].slice(0, 12)
    : DEFAULT_BRAND.palette;
  return {
    primaryColor: color("primaryColor"),
    textColor: color("textColor"),
    headingColor: color("headingColor"),
    background: color("background"),
    contentBackground: color("contentBackground"),
    buttonTextColor: color("buttonTextColor"),
    font: font("font"),
    headingFont: font("headingFont"),
    headingUppercase: typeof v.headingUppercase === "boolean" ? v.headingUppercase : DEFAULT_BRAND.headingUppercase,
    buttonRadius: num("buttonRadius", 0, 30),
    logoUrl: logo,
    logoWidth: num("logoWidth", 60, 560),
    // Fehlt der Wert (ältere Vorlage), bleibt das bisherige Aussehen: Kopf wie Inhaltsfläche, Fuß wie Hintergrund.
    headerBackground: typeof v.headerBackground === "string" && HEX.test(v.headerBackground) ? v.headerBackground.toUpperCase() : color("contentBackground"),
    headerDivider: typeof v.headerDivider === "boolean" ? v.headerDivider : DEFAULT_BRAND.headerDivider,
    footer: typeof v.footer === "string" ? v.footer.slice(0, 1000) : DEFAULT_BRAND.footer,
    footerBackground: typeof v.footerBackground === "string" && HEX.test(v.footerBackground) ? v.footerBackground.toUpperCase() : color("background"),
    footerTextColor: color("footerTextColor"),
    footerLogoUrl: ownImage(v.footerLogoUrl),
    footerLogoWidth: num("footerLogoWidth", 40, 300),
    social,
    palette: palette.length ? palette : DEFAULT_BRAND.palette,
  };
}
