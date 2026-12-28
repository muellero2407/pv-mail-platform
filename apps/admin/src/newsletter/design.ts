/**
 * Newsletter-Design (Editor-Zustand) und Umwandlung in MJML bzw. Text.
 * Farben, Schriften, Logo und Fußzeile kommen aus der Markenvorlage (CI) und werden beim Erzeugen angewendet.
 * Die Fußzeile mit Abmeldelink ({{unsubscribe_url}}) ist Pflicht und kann nicht entfernt werden.
 */
import { EXAMPLE_PERSON, personalize, unknownPlaceholders, FONT_CHOICES, SOCIAL_LABEL, SOCIAL_NETWORKS, WEB_FONTS, type Brand, type PersonalData, type SegmentDefinition, type SocialNetwork, AUDIENCE_ID, audienceStart, audienceEnd, MAX_AUDIENCE_BLOCKS, DEFAULT_NPS_QUESTION, SURVEY_PLACEHOLDER } from "@pv/shared";
import { customPlaceholderKeys, examplePerson } from "./customPlaceholders";

export type Align = "left" | "center" | "right";

/** Bedingung „nur für bestimmte Empfänger“ (gleiche Regeln wie Zielgruppen); fehlt sie, sehen alle den Baustein. */
export interface BlockAudienceProp {
  audience?: SegmentDefinition | null;
}

/** Eine Karte im Baustein „Spalten“ (Bild, Text, optional Button). */
export interface CardItem {
  src: string;
  alt: string;
  html: string;
  label: string;
  href: string;
  interest?: string;
}

export type Block = BlockAudienceProp & (
  | { id: string; type: "heading"; text: string; align: Align; size: "large" | "medium"; color: string | null }
  | { id: string; type: "text"; html: string; align: Align }
  | { id: string; type: "image"; src: string; alt: string; href: string; width: number; align: Align; interest?: string }
  | { id: string; type: "button"; label: string; href: string; align: Align; color: string | null; interest?: string }
  | { id: string; type: "video"; url: string; thumb: string; title: string }
  | { id: string; type: "columns"; src: string; alt: string; href: string; html: string; imageSide: "left" | "right"; interest?: string }
  | { id: string; type: "cards"; items: CardItem[] }
  | { id: string; type: "quote"; text: string; name: string; info: string; src: string; rating?: number | null; source?: "google" | null }
  | { id: string; type: "infobox"; html: string; color: string | null }
  | { id: string; type: "social"; align: Align }
  | { id: string; type: "event"; title: string; date: string; time: string; place: string; label: string; href: string; interest?: string }
  /** Zufriedenheitsfrage 0–10: jede Zahl verlinkt auf die persönliche Antwortseite ({{survey_url}}?s=N). */
  | { id: string; type: "nps"; question: string; low: string; high: string }
  | { id: string; type: "divider" }
  | { id: string; type: "spacer"; height: number }
);

export const MAX_CARDS = 3;
export const newCard = (n: number): CardItem => ({ src: "", alt: "", html: `<p><strong>Titel ${n}</strong></p><p>Kurzer Text.</p>`, label: "Mehr erfahren", href: "" });

/** Hat der Baustein eine wirksame Bedingung? */
export const hasAudience = (b: Block): b is Block & { audience: SegmentDefinition } => !!b.audience && b.audience.rules.length > 0 && AUDIENCE_ID.test(b.id);

/** Bausteine mit Bedingung (für Prüfung, Zählung und Vorschau). */
export function designAudiences(design: Design): Record<string, SegmentDefinition> {
  return Object.fromEntries(design.blocks.filter(hasAudience).map((b) => [b.id, b.audience]));
}

export type BlockType = Block["type"];

export interface Design {
  version: 2;
  preheader: string;
  /** Logo-Kopf aus der Markenvorlage anzeigen. */
  header: boolean;
  blocks: Block[];
}

export interface BrandContext {
  brand: Brand;
  builtinLogoUrl: string | null;
  companyName: string;
}

export const BLOCK_LABEL: Record<BlockType, string> = {
  heading: "Überschrift",
  text: "Text",
  image: "Bild",
  button: "Button",
  video: "Video",
  columns: "Bild + Text",
  cards: "Spalten",
  quote: "Kundenstimme",
  infobox: "Info-Kasten",
  social: "Social Media",
  event: "Termin",
  nps: "Zufriedenheit",
  divider: "Trennlinie",
  spacer: "Abstand",
};

export const BLOCK_ICON: Record<BlockType, string> = {
  heading: "H",
  text: "¶",
  image: "🖼",
  button: "▭",
  video: "▶",
  columns: "◧",
  cards: "▥",
  quote: "❝",
  infobox: "ℹ",
  social: "＃",
  event: "📅",
  nps: "⭐",
  divider: "—",
  spacer: "↕",
};

export const newBlockId = () => Math.random().toString(36).slice(2, 10);

export function newBlock(type: BlockType): Block {
  const id = newBlockId();
  switch (type) {
    case "heading":
      return { id, type, text: "Überschrift", align: "left", size: "large", color: null };
    case "text":
      return { id, type, html: "<p>Ihr Text …</p>", align: "left" };
    case "image":
      return { id, type, src: "", alt: "", href: "", width: 100, align: "center" };
    case "button":
      return { id, type, label: "Mehr erfahren", href: "https://mueller-systems.eu/", align: "center", color: null };
    case "video":
      return { id, type, url: "", thumb: "", title: "" };
    case "columns":
      return { id, type, src: "", alt: "", href: "", html: "<p><strong>Titel</strong></p><p>Kurzer Text zum Bild.</p>", imageSide: "left" };
    case "cards":
      return { id, type, items: [newCard(1), newCard(2)] };
    case "quote":
      return { id, type, text: "Von der Beratung bis zur Inbetriebnahme lief alles reibungslos – sehr zu empfehlen!", name: "Familie Mustermann", info: "PV-Anlage mit Speicher, 2026", src: "" };
    case "infobox":
      return { id, type, html: "<p><strong>Gut zu wissen:</strong> Hier steht ein wichtiger Hinweis.</p>", color: null };
    case "social":
      return { id, type, align: "center" };
    case "event": {
      const d = new Date(Date.now() + 14 * 86400000);
      return { id, type, title: "Infoabend Photovoltaik", date: d.toISOString().slice(0, 10), time: "18:00 Uhr", place: "Bad Königshofen", label: "Jetzt anmelden", href: "" };
    }
    case "nps":
      return { id, type, question: DEFAULT_NPS_QUESTION, low: "gar nicht wahrscheinlich", high: "sehr wahrscheinlich" };
    case "divider":
      return { id, type };
    case "spacer":
      return { id, type, height: 24 };
  }
}

/** Mischt `color` mit `base` (share = Anteil von color, 0…1) – für zarte Hintergründe aus der Hausfarbe, passend zu hellen und dunklen Vorlagen. */
export function tint(color: string, share: number, base = "#FFFFFF"): string {
  const rgb = (c: string) => {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c);
    return m ? [m[1], m[2], m[3]].map((x) => parseInt(x ?? "0", 16)) : null;
  };
  const a = rgb(color);
  const b = rgb(base) ?? [255, 255, 255];
  if (!a) return base;
  return `#${a.map((v, i) => Math.round(b[i]! + (v - b[i]!) * share).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

/** Schriftfarbe auf einem Hintergrund: Markentextfarbe, falls sie dort lesbar ist, sonst Weiß bzw. Dunkelgrau. */
export function textOn(bg: string, textColor: string): string {
  return isDark(bg) === isDark(textColor) ? (isDark(bg) ? "#FFFFFF" : "#404040") : textColor;
}

/** Termin: Datum (JJJJ-MM-TT) in Teile für das Kalenderblatt zerlegen. */
export function eventDateParts(date: string): { weekday: string; day: string; month: string; year: string; long: string } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const d = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("de-DE", { timeZone: "UTC", ...o }).format(d);
  return {
    weekday: f({ weekday: "short" }).replace(".", ""),
    day: String(d.getUTCDate()),
    month: f({ month: "short" }).replace(".", "").toUpperCase(),
    year: String(d.getUTCFullYear()),
    long: f({ weekday: "long", day: "numeric", month: "long", year: "numeric" }),
  };
}

export function defaultDesign(): Design {
  return {
    version: 2,
    preheader: "",
    header: true,
    blocks: [
      { id: newBlockId(), type: "heading", text: "Neuigkeiten von uns", align: "left", size: "large", color: null },
      {
        id: newBlockId(),
        type: "text",
        html: '<p>Hallo {{vorname|liebe Leserin, lieber Leser}},</p><p>hier steht Ihr Text. Markieren Sie Wörter, um sie <strong>fett</strong> zu machen oder einen <a href="https://mueller-systems.eu/">Link</a> einzufügen.</p>',
        align: "left",
      },
      newBlock("button"),
    ],
  };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

/** Erlaubte Link-Ziele: http(s), mailto, tel. */
export function safeUrl(url: string): string | null {
  const u = url.trim();
  return /^(https?:\/\/[^\s"<>]+|mailto:[^\s"<>]+|tel:[+\d\s/-]+)$/i.test(u) ? u : null;
}
export const safeImageUrl = (url: string): string | null => (/^https:\/\/[^\s"<>]+$/i.test(url.trim()) ? url.trim() : null);

/** Ergänzt fehlendes https:// bei Eingaben wie „www.example.de“. */
export function normalizeLink(url: string): string {
  const u = url.trim();
  if (!u) return "";
  if (/^[\w.+-]+@[\w-]+\.[\w.-]+$/.test(u)) return `mailto:${u}`;
  if (/^(https?:|mailto:|tel:)/i.test(u)) return u;
  return `https://${u}`;
}

// ---------------------------------------------------------------------------
// Rich-Text: nur eine kleine Positivliste an Tags (keine Attribute außer href).
// ---------------------------------------------------------------------------

const ALLOWED: Record<string, string> = { P: "p", BR: "br", STRONG: "strong", B: "strong", EM: "em", I: "em", U: "u", A: "a", UL: "ul", OL: "ol", LI: "li", DIV: "p", H1: "p", H2: "p", H3: "p" };

/** Bereinigt HTML aus dem Text-Editor (z. B. auch eingefügte Inhalte aus Word/Websites). */
export function sanitizeHtml(html: string): string {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return esc(node.textContent ?? "");
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const el = node as Element;
    const inner = Array.from(el.childNodes).map(walk).join("");
    const tag = ALLOWED[el.tagName];
    if (!tag) return ["SCRIPT", "STYLE", "TITLE", "HEAD", "META"].includes(el.tagName) ? "" : inner;
    if (tag === "br") return "<br>";
    if (tag === "a") {
      const href = safeUrl(el.getAttribute("href") ?? "");
      return href ? `<a href="${esc(href)}">${inner}</a>` : inner;
    }
    if (tag === "p" && !inner.trim()) return "";
    return `<${tag}>${inner}</${tag}>`;
  };
  // Loser Text zwischen Absätzen/Listen → je Abschnitt in ein eigenes <p> (nie Listen in Absätze schachteln).
  const parts: string[] = [];
  let loose = "";
  const flush = () => {
    const t = loose.replace(/^(<br>)+|(<br>)+$/g, "");
    if (t.replace(/<[^>]+>|&nbsp;|\s/g, "")) parts.push(`<p>${t}</p>`);
    loose = "";
  };
  for (const child of Array.from(doc.body.childNodes)) {
    const out = walk(child);
    if (/^<(p|ul|ol)>/.test(out)) {
      flush();
      parts.push(out);
    } else loose += out;
  }
  flush();
  return parts.join("").replace(/(<br>)+(<\/p>)/g, "$2");
}

/** Inline-Stile für E-Mail-Programme ergänzen (bereinigtes HTML hat keine Attribute außer href). */
function styleHtml(html: string, linkColor: string): string {
  return html
    .replace(/<p>/g, '<p style="margin:0 0 12px">')
    .replace(/<ul>/g, '<ul style="margin:0 0 12px;padding-left:22px">')
    .replace(/<ol>/g, '<ol style="margin:0 0 12px;padding-left:22px">')
    .replace(/<li>/g, '<li style="margin:0 0 4px">')
    .replace(/<a href=/g, `<a style="color:${linkColor};text-decoration:underline" href=`);
}

function htmlToPlain(html: string): string {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const el = node as Element;
    const inner = Array.from(el.childNodes).map(walk).join("");
    switch (el.tagName) {
      case "BR":
        return "\n";
      case "P":
        return `${inner.trim()}\n\n`;
      case "LI":
        return `- ${inner.trim()}\n`;
      case "UL":
      case "OL":
        return `${inner}\n`;
      case "A": {
        const href = el.getAttribute("href") ?? "";
        return href && href !== inner ? `${inner} (${href.replace(/^mailto:/, "")})` : inner;
      }
      default:
        return inner;
    }
  };
  return Array.from(doc.body.childNodes).map(walk).join("").replace(/\n{3,}/g, "\n\n").trim();
}

/** Alte Entwürfe (Version 1, Textformat mit **fett** und [Link](…)) übernehmen. */
function legacyTextToHtml(text: string): string {
  const inline = (s: string) =>
    esc(s)
      .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (_m, label: string, url: string) => {
        const target = safeUrl(url.replace(/&amp;/g, "&"));
        return target ? `<a href="${esc(target)}">${label}</a>` : label;
      });
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((para) => {
      const lines = para.split("\n");
      if (lines.every((l) => /^\s*[-•]\s+/.test(l))) return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*[-•]\s+/, ""))}</li>`).join("")}</ul>`;
      return `<p>${lines.map(inline).join("<br>")}</p>`;
    })
    .join("");
}

/** Lädt ein gespeichertes Design (auch ältere Fassungen). */
export function migrateDesign(raw: unknown): Design {
  const d = (raw && typeof raw === "object" ? raw : {}) as { version?: number; preheader?: string; header?: boolean; blocks?: unknown[] };
  if (d.version === 2 && Array.isArray(d.blocks)) return { version: 2, preheader: d.preheader ?? "", header: d.header !== false, blocks: d.blocks as Block[] };
  const blocks: Block[] = [];
  let header = false;
  for (const b of (d.blocks ?? []) as Record<string, unknown>[]) {
    const id = typeof b.id === "string" ? b.id : newBlockId();
    const align = (["left", "center", "right"].includes(b.align as string) ? b.align : "left") as Align;
    switch (b.type) {
      case "logo":
        header = true;
        break;
      case "heading":
        blocks.push({ id, type: "heading", text: String(b.text ?? ""), align, size: "large", color: null });
        break;
      case "text":
        blocks.push({ id, type: "text", html: legacyTextToHtml(String(b.text ?? "")), align: "left" });
        break;
      case "image":
        blocks.push({ id, type: "image", src: String(b.src ?? ""), alt: String(b.alt ?? ""), href: String(b.href ?? ""), width: Math.round((Math.min(600, Number(b.width) || 600) / 600) * 100), align: "center" });
        break;
      case "button":
        blocks.push({ id, type: "button", label: String(b.label ?? ""), href: String(b.href ?? ""), align, color: null });
        break;
      case "divider":
        blocks.push({ id, type: "divider" });
        break;
      case "spacer":
        blocks.push({ id, type: "spacer", height: Number(b.height) || 24 });
        break;
    }
  }
  return { version: 2, preheader: d.preheader ?? "", header, blocks };
}

// ---------------------------------------------------------------------------
// MJML
// ---------------------------------------------------------------------------

const hex = (c: string | null | undefined, fallback: string) => (c && /^#[0-9a-f]{6}$/i.test(c) ? c : fallback);
export const fontStack = (f: keyof typeof FONT_CHOICES) => FONT_CHOICES[f] ?? FONT_CHOICES.arial;
const BODY_WIDTH = 600;
const PAD = 24;

export function logoUrl(ctx: BrandContext): string | null {
  return ctx.brand.logoUrl ?? ctx.builtinLogoUrl;
}

/** Adresse des öffentlichen Workers (für Schriften und Social-Symbole), abgeleitet vom eingebauten Logo. */
export function publicBase(ctx: BrandContext): string | null {
  return ctx.builtinLogoUrl ? ctx.builtinLogoUrl.replace(/\/f\/logo\.png$/, "") : null;
}

/** true = dunkle Farbe (helle Schrift/Symbole darauf). */
export function isDark(color: string): boolean {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!m) return false;
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x ?? "0", 16) / 255) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.5;
}

/** @font-face-Regeln für mitgelieferte Webfonts (vom öffentlichen Worker). */
export function fontFaceCss(ctx: BrandContext): string {
  const base = publicBase(ctx);
  if (!base) return "";
  return [...new Set([ctx.brand.font, ctx.brand.headingFont])]
    .map((f) => WEB_FONTS[f])
    .filter((w): w is NonNullable<typeof w> => !!w)
    .flatMap((w) => w.weights.map((wt) => `@font-face { font-family: '${w.name}'; font-style: normal; font-weight: ${wt}; src: url('${base}/f/fonts/${w.name.toLowerCase()}-${wt}.woff2') format('woff2'); }`))
    .join(" ");
}

/** Social-Links der Markenvorlage mit Symbol-Adresse (hell oder dunkel je nach Fußzeilen-Hintergrund). */
export function socialLinks(ctx: BrandContext, background = ctx.brand.footerBackground ?? "#F2F2F2"): { network: SocialNetwork; href: string; icon: string }[] {
  const base = publicBase(ctx);
  if (!base) return [];
  const variant = isDark(background) ? "light" : "dark";
  return SOCIAL_NETWORKS.flatMap((n) => {
    const href = safeUrl(ctx.brand.social?.[n] ?? "");
    return href ? [{ network: n, href, icon: `${base}/f/social/${n}-${variant}.png` }] : [];
  });
}

export function toMjml(design: Design, subject: string, ctx: BrandContext): string {
  const b = ctx.brand;
  const primary = hex(b.primaryColor, "#6FC724");
  const textColor = hex(b.textColor, "#404040");
  const headingColor = hex(b.headingColor, textColor);
  const contentBg = hex(b.contentBackground, "#FFFFFF");
  const font = fontStack(b.font);
  const headingFont = fontStack(b.headingFont);
  const section = (inner: string, padding = "0") => `<mj-section background-color="${contentBg}" padding="${padding}"><mj-column>${inner}</mj-column></mj-section>`;
  const headingAttrs = (size: "large" | "medium") =>
    `font-family="${esc(headingFont)}" font-size="${size === "large" ? 28 : 21}px" font-weight="700" line-height="1.2"${b.headingUppercase ? ' css-class="pv-upper"' : ""}`;
  const headingText = (t: string) => esc(b.headingUppercase ? t.toUpperCase() : t);

  const parts = design.blocks.map((blk) => {
    const out = blockMjml(blk);
    return out && hasAudience(blk) ? `<mj-raw>${audienceStart(blk.id)}</mj-raw>${out}<mj-raw>${audienceEnd(blk.id)}</mj-raw>` : out;
  });
  function blockMjml(blk: Block): string {
    switch (blk.type) {
      case "heading":
        return section(`<mj-text ${headingAttrs(blk.size)} color="${hex(blk.color, headingColor)}" align="${blk.align}" padding="14px ${PAD}px 6px">${headingText(blk.text)}</mj-text>`);
      case "text":
        return section(`<mj-text align="${blk.align}" padding="6px ${PAD}px">${styleHtml(blk.html, primary)}</mj-text>`);
      case "image": {
        const src = safeImageUrl(blk.src);
        if (!src) return "";
        const href = safeUrl(blk.href);
        const width = Math.round(((BODY_WIDTH - 2 * PAD) * Math.max(10, Math.min(100, blk.width || 100))) / 100);
        return section(`<mj-image src="${esc(src)}" alt="${esc(blk.alt)}" width="${width}px" align="${blk.align}"${href ? ` href="${esc(href)}"` : ""} padding="8px ${PAD}px" />`);
      }
      case "button": {
        const href = safeUrl(blk.href);
        if (!href) return "";
        return section(
          `<mj-button href="${esc(href)}" align="${blk.align}" background-color="${hex(blk.color, primary)}" color="${hex(b.buttonTextColor, "#FFFFFF")}" border-radius="${b.buttonRadius}px" font-size="16px" font-weight="700" inner-padding="13px 28px" padding="14px ${PAD}px">${esc(blk.label)}</mj-button>`,
        );
      }
      case "video": {
        const thumb = safeImageUrl(blk.thumb);
        const href = safeUrl(blk.url);
        if (!thumb || !href) return "";
        return section(`<mj-image src="${esc(thumb)}" alt="${esc(blk.title ? `Video: ${blk.title}` : "Video ansehen")}" href="${esc(href)}" padding="8px ${PAD}px" />`);
      }
      case "columns": {
        const src = safeImageUrl(blk.src);
        const href = safeUrl(blk.href);
        const img = src ? `<mj-column width="45%" vertical-align="middle"><mj-image src="${esc(src)}" alt="${esc(blk.alt)}"${href ? ` href="${esc(href)}"` : ""} padding="8px ${PAD}px" /></mj-column>` : "";
        const txt = `<mj-column width="${src ? "55%" : "100%"}" vertical-align="middle"><mj-text padding="8px ${PAD}px">${styleHtml(blk.html, primary)}</mj-text></mj-column>`;
        return `<mj-section background-color="${contentBg}" padding="0"${blk.imageSide === "right" && src ? ' direction="rtl"' : ""}>${img}${txt}</mj-section>`;
      }
      case "cards": {
        const items = blk.items.slice(0, MAX_CARDS);
        if (!items.length) return "";
        const width = `${(100 / items.length).toFixed(2)}%`;
        const cols = items.map((it) => {
          const src = safeImageUrl(it.src);
          const href = safeUrl(it.href);
          return (
            `<mj-column width="${width}" vertical-align="top">` +
            (src ? `<mj-image src="${esc(src)}" alt="${esc(it.alt)}"${href ? ` href="${esc(href)}"` : ""} padding="8px 8px 4px" />` : "") +
            `<mj-text padding="8px 8px 0" font-size="15px">${styleHtml(it.html, primary)}</mj-text>` +
            (href && it.label.trim()
              ? `<mj-button href="${esc(href)}" align="left" background-color="${primary}" color="${hex(b.buttonTextColor, "#FFFFFF")}" border-radius="${b.buttonRadius}px" font-size="14px" font-weight="700" inner-padding="10px 18px" padding="4px 8px 12px">${esc(it.label)}</mj-button>`
              : "") +
            `</mj-column>`
          );
        });
        return `<mj-section background-color="${contentBg}" padding="4px ${PAD - 8}px">${cols.join("")}</mj-section>`;
      }
      case "quote": {
        if (!blk.text.trim()) return "";
        const bg = tint(primary, 0.14, contentBg);
        const fg = textOn(bg, textColor);
        const src = safeImageUrl(blk.src);
        const stars = blk.rating && blk.rating >= 1 && blk.rating <= 5 ? `<mj-text padding="0 16px 2px" font-size="18px" color="#F4B400" letter-spacing="2px">${"★".repeat(blk.rating)}${blk.rating < 5 ? `<span style="color:${fg};opacity:.35">${"★".repeat(5 - blk.rating)}</span>` : ""}</mj-text>` : "";
        const meta = [blk.info.trim(), blk.source === "google" ? "Google-Bewertung" : ""].filter(Boolean).map(esc).join(" · ");
        const body =
          stars +
          `<mj-text padding="6px 16px 0" font-size="17px" font-style="italic" line-height="1.5" color="${fg}">„${esc(blk.text.trim())}“</mj-text>` +
          `<mj-text padding="10px 16px 4px" font-size="14px" color="${fg}"><strong>${esc(blk.name)}</strong>${meta ? `<br><span style="opacity:.8">${meta}</span>` : ""}</mj-text>`;
        const cols = src
          ? `<mj-column width="26%" vertical-align="middle"><mj-image src="${esc(src)}" alt="${esc(blk.name)}" width="110px" border-radius="55px" padding="8px 8px" /></mj-column><mj-column width="74%" vertical-align="middle">${body}</mj-column>`
          : `<mj-column>${body}</mj-column>`;
        return `<mj-wrapper background-color="${contentBg}" padding="8px ${PAD}px"><mj-section background-color="${bg}" border-left="4px solid ${primary}" padding="14px 8px">${cols}</mj-section></mj-wrapper>`;
      }
      case "infobox": {
        const bg = hex(blk.color, tint(primary, 0.16, contentBg));
        const fg = textOn(bg, textColor);
        const link = bg.toUpperCase() === primary.toUpperCase() ? fg : primary;
        return `<mj-wrapper background-color="${contentBg}" padding="8px ${PAD}px"><mj-section background-color="${bg}" border-radius="8px" padding="10px 6px"><mj-column><mj-text color="${fg}" padding="6px 14px">${styleHtml(blk.html, link)}</mj-text></mj-column></mj-section></mj-wrapper>`;
      }
      case "social": {
        const links = socialLinks(ctx, contentBg);
        if (!links.length) return "";
        return section(
          `<mj-social mode="horizontal" align="${blk.align}" icon-size="32px" padding="10px ${PAD}px">${links.map((x) => `<mj-social-element src="${esc(x.icon)}" href="${esc(x.href)}" alt="${SOCIAL_LABEL[x.network]}" background-color="transparent" padding="4px 8px" />`).join("")}</mj-social>`,
        );
      }
      case "event": {
        const dp = eventDateParts(blk.date);
        if (!dp || !blk.title.trim()) return "";
        const href = safeUrl(blk.href);
        const onPrimary = hex(b.buttonTextColor, "#FFFFFF");
        const details = [blk.time.trim() ? `${dp.long}, ${blk.time.trim()}` : dp.long, blk.place.trim()].filter(Boolean).map(esc).join("<br>");
        return (
          `<mj-section background-color="${contentBg}" padding="10px ${PAD - 8}px">` +
          `<mj-column width="28%" vertical-align="middle"><mj-text align="center" container-background-color="${primary}" color="${onPrimary}" padding="12px 8px" line-height="1.15"><div style="font-size:13px;font-weight:700">${esc(dp.weekday.toUpperCase())}</div><div style="font-size:38px;font-weight:700">${dp.day}</div><div style="font-size:14px;font-weight:700">${esc(dp.month)} ${dp.year}</div></mj-text></mj-column>` +
          `<mj-column width="72%" vertical-align="middle"><mj-text ${headingAttrs("medium")} color="${headingColor}" padding="6px 16px 4px">${headingText(blk.title)}</mj-text><mj-text padding="2px 16px 6px" font-size="15px">${details}</mj-text>` +
          (href && blk.label.trim()
            ? `<mj-button href="${esc(href)}" align="left" background-color="${primary}" color="${onPrimary}" border-radius="${b.buttonRadius}px" font-size="15px" font-weight="700" inner-padding="11px 22px" padding="6px 16px">${esc(blk.label)}</mj-button>`
            : "") +
          `</mj-column></mj-section>`
        );
      }
      case "nps": {
        if (!blk.question.trim()) return "";
        // Tabelle mit 11 verlinkten Feldern (funktioniert auch in Outlook); jede Zahl = eigener Link.
        const cells = Array.from(
          { length: 11 },
          (_, n) =>
            `<td style="padding:2px" align="center"><a href="${SURVEY_PLACEHOLDER}?s=${n}" style="display:block;border:1px solid ${primary};border-radius:4px;color:${textColor};font-weight:700;font-size:15px;line-height:34px;text-decoration:none;background:${contentBg}">${n}</a></td>`,
        ).join("");
        const ends = blk.low.trim() || blk.high.trim()
          ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:12px;color:${textColor};opacity:.75"><tr><td align="left">0 = ${esc(blk.low.trim())}</td><td align="right">10 = ${esc(blk.high.trim())}</td></tr></table>`
          : "";
        return section(
          `<mj-text padding="8px ${PAD}px 4px" font-weight="700">${esc(blk.question.trim())}</mj-text>` +
            `<mj-text padding="0 ${PAD - 2}px 10px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed"><tr>${cells}</tr></table>${ends}</mj-text>`,
        );
      }
      case "divider":
        return section(`<mj-divider border-color="${primary}" border-width="2px" padding="14px ${PAD}px" />`);
      case "spacer":
        return section(`<mj-spacer height="${Math.max(4, Math.min(120, Math.round(blk.height) || 24))}px" />`);
    }
  }

  const logo = logoUrl(ctx);
  const headerBg = hex(b.headerBackground, contentBg);
  const head =
    design.header && logo
      ? `<mj-section background-color="${headerBg}" padding="${b.headerDivider ? "20px 0 8px" : "28px 0"}"><mj-column><mj-image src="${esc(logo)}" width="${b.logoWidth}px" alt="${esc(ctx.companyName || "Logo")}" href="https://mueller-systems.eu/" padding="0 ${PAD}px" /></mj-column></mj-section>` +
        (b.headerDivider ? `\n    <mj-section background-color="${headerBg}" padding="0"><mj-column><mj-divider border-color="${primary}" border-width="3px" padding="8px ${PAD}px 4px" /></mj-column></mj-section>` : "")
      : "";
  const footerBg = hex(b.footerBackground, hex(b.background, "#F2F2F2"));
  const footerColor = hex(b.footerTextColor, "#6B6B6B");
  const footer = esc(b.footer.trim()).replace(/\n/g, "<br>");
  const footerLogo = safeImageUrl(b.footerLogoUrl ?? "");
  const social = socialLinks(ctx);
  const fontFaces = fontFaceCss(ctx);
  return `<mjml>
  <mj-head>
    <mj-title>${esc(subject)}</mj-title>
    ${design.preheader.trim() ? `<mj-preview>${esc(design.preheader.trim())}</mj-preview>` : ""}
    <mj-attributes>
      <mj-all font-family="${esc(font)}" />
      <mj-text font-size="16px" line-height="1.55" color="${textColor}" />
    </mj-attributes>
    ${fontFaces ? `<mj-style>${fontFaces}</mj-style>` : ""}
    <mj-style>.pv-upper div { text-transform: uppercase; letter-spacing: .02em; } a { color: ${primary}; }</mj-style>
  </mj-head>
  <mj-body background-color="${hex(b.background, "#F2F2F2")}" width="${BODY_WIDTH}px">
    ${head}
    ${parts.filter(Boolean).join("\n    ")}
    <mj-section background-color="${contentBg}" padding="0 0 16px"><mj-column><mj-spacer height="8px" /></mj-column></mj-section>
    <mj-section background-color="${footerBg}" padding="20px 0">
      <mj-column>
        ${footerLogo ? `<mj-image src="${esc(footerLogo)}" width="${b.footerLogoWidth}px" alt="${esc(ctx.companyName || "Logo")}" padding="4px ${PAD}px 12px" />` : ""}
        ${social.length ? `<mj-social mode="horizontal" align="center" icon-size="32px" padding="4px ${PAD}px 12px">${social.map((x) => `<mj-social-element src="${esc(x.icon)}" href="${esc(x.href)}" alt="${SOCIAL_LABEL[x.network]}" background-color="transparent" padding="4px 8px" />`).join("")}</mj-social>` : ""}
        <mj-text font-size="12px" line-height="1.5" color="${footerColor}" align="center">${footer}${footer ? "<br><br>" : ""}<a href="{{unsubscribe_url}}" style="color:${footerColor}">Newsletter-Einstellungen ändern oder abmelden</a></mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`;
}

export function toText(design: Design, ctx: BrandContext): string {
  const out: string[] = [];
  for (const b of design.blocks) {
    const before = out.length;
    blockText(b);
    if (hasAudience(b) && out.length > before) {
      out.splice(before, 0, audienceStart(b.id));
      out.push(audienceEnd(b.id));
    }
  }
  function blockText(b: Block) {
    switch (b.type) {
      case "heading":
        out.push(b.text.toUpperCase());
        break;
      case "text":
        out.push(htmlToPlain(b.html));
        break;
      case "image":
        if (safeImageUrl(b.src) && b.alt) out.push(`[${b.alt}]`);
        break;
      case "button":
        if (safeUrl(b.href)) out.push(`${b.label}: ${b.href.trim()}`);
        break;
      case "video":
        if (safeUrl(b.url)) out.push(`Video${b.title ? ` „${b.title}“` : ""}: ${b.url.trim()}`);
        break;
      case "columns":
        out.push(htmlToPlain(b.html));
        break;
      case "cards":
        for (const it of b.items.slice(0, MAX_CARDS)) {
          out.push(htmlToPlain(it.html));
          if (safeUrl(it.href) && it.label.trim()) out.push(`${it.label}: ${it.href.trim()}`);
        }
        break;
      case "quote":
        if (b.text.trim())
          out.push(`${b.rating ? `${"★".repeat(b.rating)}${"☆".repeat(5 - b.rating)}\n` : ""}„${b.text.trim()}“\n– ${[b.name, b.info, b.source === "google" ? "Google-Bewertung" : ""].filter((x) => x.trim()).join(", ")}`);
        break;
      case "infobox":
        out.push(htmlToPlain(b.html));
        break;
      case "social": {
        const links = socialLinks(ctx);
        if (links.length) out.push(links.map((x) => `${SOCIAL_LABEL[x.network]}: ${x.href}`).join("\n"));
        break;
      }
      case "event": {
        const dp = eventDateParts(b.date);
        if (!dp || !b.title.trim()) break;
        out.push([`TERMIN: ${b.title.trim()}`, b.time.trim() ? `${dp.long}, ${b.time.trim()}` : dp.long, b.place.trim(), safeUrl(b.href) && b.label.trim() ? `${b.label}: ${b.href.trim()}` : ""].filter(Boolean).join("\n"));
        break;
      }
      case "nps":
        if (b.question.trim()) out.push(`${b.question.trim()}\nIhre Antwort (0 = ${b.low.trim()}, 10 = ${b.high.trim()}): ${SURVEY_PLACEHOLDER}`);
        break;
      case "divider":
        out.push("----------");
        break;
      default:
        break;
    }
  }
  out.push("--", ctx.brand.footer.trim(), "", "Newsletter-Einstellungen ändern oder abmelden: {{unsubscribe_url}}");
  return out.join("\n\n").replace(/\n{3,}/g, "\n\n");
}

/** Hinweise vor dem Speichern/Versand (keine harten Fehler). */
export function warnings(design: Design, subject: string, ctx: BrandContext): string[] {
  const w: string[] = [];
  if (!subject.trim()) w.push("Betreff fehlt.");
  if (ctx.brand.footer.includes("[")) w.push("Fußzeile: Anschrift fehlt noch – bitte unter „Markenvorlage“ eintragen (Pflichtangabe).");
  for (const b of design.blocks) {
    if (b.type === "button" && !safeUrl(b.href)) w.push(`Button „${b.label}“: Link fehlt oder ist ungültig.`);
    if ((b.type === "image" || b.type === "columns") && !safeImageUrl(b.src)) w.push(`${BLOCK_LABEL[b.type]}: noch kein Bild ausgewählt (wird sonst weggelassen).`);
    if (b.type === "image" && safeImageUrl(b.src) && !b.alt.trim()) w.push("Bild: Bildbeschreibung fehlt (wird angezeigt, wenn Bilder blockiert sind).");
    if (b.type === "video" && (!safeImageUrl(b.thumb) || !safeUrl(b.url))) w.push("Video: noch kein Video-Link übernommen (wird sonst weggelassen).");
    if (b.type === "cards")
      b.items.slice(0, MAX_CARDS).forEach((it, i) => {
        if (it.label.trim() && it.href.trim() && !safeUrl(it.href)) w.push(`Spalten, Karte ${i + 1}: Link ist ungültig.`);
        if (safeImageUrl(it.src) && !it.alt.trim()) w.push(`Spalten, Karte ${i + 1}: Bildbeschreibung fehlt.`);
      });
    if (b.type === "quote" && !b.text.trim()) w.push("Kundenstimme: Text fehlt (wird sonst weggelassen).");
    if (b.type === "event") {
      if (!eventDateParts(b.date) || !b.title.trim()) w.push("Termin: Titel oder Datum fehlt (wird sonst weggelassen).");
      else if (b.date < new Date().toISOString().slice(0, 10)) w.push(`Termin „${b.title}“: Das Datum liegt in der Vergangenheit.`);
      if (b.href.trim() && !safeUrl(b.href)) w.push(`Termin „${b.title}“: Link ist ungültig.`);
    }
    if (b.type === "nps" && !b.question.trim()) w.push("Zufriedenheit: Frage fehlt (wird sonst weggelassen).");
    if (b.type === "social" && !socialLinks(ctx).length) w.push("Social Media: In der Markenvorlage sind keine Social-Media-Links eingetragen (Baustein wird weggelassen).");
  }
  if (design.blocks.filter((b) => b.type === "nps").length > 1) w.push("Zufriedenheit: Bitte nur einen Baustein je Mail – es zählt eine Antwort je Empfänger.");
  const conditional = design.blocks.filter(hasAudience).length;
  if (conditional > MAX_AUDIENCE_BLOCKS) w.push(`Höchstens ${MAX_AUDIENCE_BLOCKS} Bausteine mit „nur für bestimmte Empfänger“ – weitere werden allen gezeigt.`);
  if (design.blocks.some((b) => b.audience && b.audience.rules.length === 0))
    w.push("Ein Baustein ist auf „nur für bestimmte Empfänger“ gestellt, hat aber noch keine Bedingung – er wird allen gezeigt.");
  if (/https:\/\/[\w.-]+\.workers\.dev\//i.test(JSON.stringify(design.blocks.map((b) => ("href" in b ? b.href : "html" in b ? b.html : ""))))) w.push("Ein Link führt noch auf die Testadresse der Website. Bitte erst versenden, wenn die neue Website online ist.");
  const unknown = unknownPlaceholders(`${subject}\n${JSON.stringify(design)}`, customPlaceholderKeys());
  if (unknown.length)
    w.push(`Unbekannter Platzhalter: ${unknown.map((k) => `{{${k}}}`).join(", ")} – bleibt so in der Mail stehen (Liste: Einstellungen → Platzhalter).`);
  return [...new Set(w)];
}

/** Vorschau: Platzhalter mit Beispieldaten (oder den Daten eines echten Kontakts) füllen. */
export function previewPersonalize(html: string, data: PersonalData = examplePerson()): string {
  return personalize(html, data, "html").replace(/\{\{unsubscribe_url\}\}/g, "#").replace(/\{\{survey_url\}\}/g, "#");
}
