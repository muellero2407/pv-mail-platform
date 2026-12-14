/**
 * Öffnungs- und Klickmessung (Phase 4d).
 *
 * - Beim Versandstart werden alle http(s)-Links des Newsletter-HTML in Reihenfolge erfasst (campaign_links).
 * - Je Mail werden sie durch `<PUBLIC_BASE_URL>/t/c/<token>/<idx>` ersetzt und ein 1×1-Pixel `/t/o/<token>` angehängt.
 *   Token = signierte Nachrichten-ID (Kontext „track:v1:“) – keine Personendaten im Link.
 * - Abmeldelink, mailto: und tel: bleiben unverändert.
 */
import { signId, verifySignedId } from "../lib/signed-id.js";

export const TRACK_CONTEXT = "track:v1:";
const TOKEN_PLACEHOLDER = "__PV_TRACK_TOKEN__";
const MAX_LINKS = 200;

const HREF_RE = /(<a\b[^>]*?\bhref\s*=\s*)(["'])(https?:\/\/[^"']+)\2/gi;

const decodeEntities = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

const textOf = (html: string) =>
  decodeEntities(html.replace(/<img\b[^>]*\balt\s*=\s*(["'])(.*?)\1[^>]*>/gi, " $2 ").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();

export interface ExtractedLink {
  idx: number;
  url: string;
  label: string | null;
}

/** Alle http(s)-Links in Reihenfolge, mit Linktext (bzw. Alt-Text eines verlinkten Bildes). */
export function extractLinks(html: string): ExtractedLink[] {
  const out: ExtractedLink[] = [];
  for (const m of html.matchAll(HREF_RE)) {
    if (out.length >= MAX_LINKS) break;
    const start = (m.index ?? 0) + m[0].length;
    const end = html.indexOf("</a>", start);
    const inner = end > 0 ? html.slice(html.indexOf(">", start) + 1, end) : "";
    const label = textOf(inner).slice(0, 200) || null;
    out.push({ idx: out.length, url: decodeEntities(m[3]!), label });
  }
  return out;
}

/**
 * Bereitet das HTML eines Newsletters für die Messung vor (einmal je Päckchen): Links → Weiterleitung mit
 * Token-Platzhalter, Pixel vor </body>. `forMessage` setzt danach je Mail nur noch das Token ein.
 * `linkIds` ordnet jeder Ziel-URL ihre feste Nummer zu (campaign_links); unbekannte Links bleiben unverändert.
 */
export function prepareTrackedHtml(html: string, publicBase: string, linkIds: ReadonlyMap<string, number>): string {
  const base = publicBase.replace(/\/+$/, "");
  let out = html.replace(HREF_RE, (all, pre: string, q: string, url: string) => {
    const idx = linkIds.get(decodeEntities(url));
    return idx === undefined ? all : `${pre}${q}${base}/t/c/${TOKEN_PLACEHOLDER}/${idx}${q}`;
  });
  const pixel = `<img src="${base}/t/o/${TOKEN_PLACEHOLDER}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;margin:0;padding:0" />`;
  out = /<\/body>/i.test(out) ? out.replace(/<\/body>/i, `${pixel}</body>`) : out + pixel;
  return out;
}

export async function trackingToken(secret: string, messageId: string): Promise<string> {
  return signId(secret, TRACK_CONTEXT, messageId);
}

export function forMessage(preparedHtml: string, token: string): string {
  return preparedHtml.replaceAll(TOKEN_PLACEHOLDER, token);
}

export async function verifyTrackingToken(secret: string, token: string): Promise<string | null> {
  return verifySignedId(secret, TRACK_CONTEXT, token);
}

/** URL-Vergleich für die Zuordnung Button → Interesse (Groß/klein im Host, Schluss-Slash egal). */
export function sameUrl(a: string, b: string): boolean {
  const norm = (s: string) => {
    try {
      const u = new URL(s.trim());
      return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, "")}${u.search}${u.hash}`;
    } catch {
      return s.trim();
    }
  };
  return norm(a) === norm(b);
}

/** Interessen aus dem Editor-Entwurf: Buttons, verlinkte Bilder, Termine und Karten (Baustein „Spalten“) mit gesetztem „interest“. */
export function interestsFromDesign(designJson: string | null): { href: string; interest: string }[] {
  if (!designJson) return [];
  try {
    type Linkish = { href?: unknown; interest?: unknown; items?: unknown };
    const d = JSON.parse(designJson) as { blocks?: Linkish[] };
    return (d.blocks ?? [])
      .flatMap((b) => [b, ...(Array.isArray(b.items) ? (b.items as Linkish[]) : [])])
      .filter((b) => typeof b.href === "string" && typeof b.interest === "string" && b.interest.trim())
      .map((b) => ({ href: (b.href as string).trim(), interest: normalizeInterest(b.interest as string) }))
      .filter((x) => x.interest);
  } catch {
    return [];
  }
}

export const normalizeInterest = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 60);
export const INTEREST_PREFIX = "Interesse: ";
export const interestTagName = (interest: string) => `${INTEREST_PREFIX}${interest}`;

// ---------------------------------------------------------------------------
// Automatische Abrufe erkennen
// ---------------------------------------------------------------------------

const BOT_UA = /bot\b|crawl|spider|preview|scanner|python|curl|wget|go-http|okhttp|java\/|headless|phantom|safelinks|proofpoint|mimecast|barracuda|urldefense|symantec|trendmicro|forcepoint|checkpoint|libwww|httpclient/i;
const SCANNER_ORG = /proofpoint|mimecast|barracuda|forcepoint|trend ?micro|symantec|broadcom|cisco|zscaler|sophos|fortinet|check ?point|palo alto/i;

export interface RequestInfo {
  userAgent: string;
  asOrganization: string;
  method: string;
  /** Land/Bundesland, z. B. "DE-BY" (nur grob, keine IP). */
  region?: string | null;
}

/**
 * Öffnung: Apple Mail Privacy Protection lädt Bilder vorab über Apple-Server (ohne echte Öffnung),
 * erkennbar am Netz (Apple) bzw. am nackten User-Agent „Mozilla/5.0“. Bots und Scanner ebenso automatisch.
 * Google-/Yahoo-Bildproxys laden erst beim Öffnen → zählen als echte Öffnung.
 */
export function isAutomaticOpen(r: RequestInfo): boolean {
  const ua = r.userAgent.trim();
  if (/googleimageproxy|yahoomailproxy|ymailproxy/i.test(ua)) return false;
  if (/apple/i.test(r.asOrganization) || ua === "Mozilla/5.0" || ua === "") return true;
  return BOT_UA.test(ua) || SCANNER_ORG.test(r.asOrganization);
}

/**
 * Klick: Sicherheits-Scanner (Microsoft Safe Links, Proofpoint …) rufen Links kurz nach der Zustellung auf.
 * Automatisch, wenn: HEAD-Anfrage, Bot-Kennung, Scanner-Netz, sehr kurz nach dem Versand, oder mehrere Links
 * derselben Mail binnen Sekunden (Serie).
 */
export function isAutomaticClick(r: RequestInfo, msSinceSent: number | null, burst: boolean): boolean {
  if (r.method === "HEAD") return true;
  const ua = r.userAgent.trim();
  if (!ua || BOT_UA.test(ua) || SCANNER_ORG.test(r.asOrganization)) return true;
  if (msSinceSent !== null && msSinceSent >= 0 && msSinceSent < 20_000) return true;
  return burst;
}

export const trackingTokenPlaceholder = TOKEN_PLACEHOLDER;

// ---------------------------------------------------------------------------
// UTM-Kennzeichnung der eigenen Website-Links (Auswertung in der Website-Statistik)
// ---------------------------------------------------------------------------

/** Kurzname für utm_campaign (keine Personendaten, nur der Newsletter-Name). */
export function utmSlug(name: string | null): string {
  const s = (name ?? "newsletter")
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return s || "newsletter";
}

/**
 * Hängt utm_source/utm_medium/utm_campaign an Links auf eigene Domains (ownHosts) an.
 * Vorhandene utm_-Angaben im Link bleiben unverändert; fremde Websites bekommen nichts.
 */
export function withUtm(url: string, ownHosts: readonly string[], campaignName: string | null, medium: "newsletter" | "automation"): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (!ownHosts.includes(host)) return url;
  if ([...u.searchParams.keys()].some((k) => k.toLowerCase().startsWith("utm_"))) return url;
  u.searchParams.set("utm_source", "newsletter");
  u.searchParams.set("utm_medium", medium === "automation" ? "automation" : "email");
  u.searchParams.set("utm_campaign", utmSlug(campaignName));
  return u.toString();
}
