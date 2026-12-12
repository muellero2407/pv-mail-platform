/**
 * Newsletter-Design (Editor-Zustand) und Umwandlung in MJML bzw. Text.
 * Die Fußzeile mit Abmeldelink ({{unsubscribe_url}}) ist Pflicht und kann nicht entfernt werden.
 */

export type Align = "left" | "center" | "right";

export type Block =
  | { id: string; type: "logo"; align: Align }
  | { id: string; type: "heading"; text: string; align: Align }
  | { id: string; type: "text"; text: string }
  | { id: string; type: "image"; src: string; alt: string; href: string; width: number }
  | { id: string; type: "button"; label: string; href: string; align: Align }
  | { id: string; type: "divider" }
  | { id: string; type: "spacer"; height: number };

export type BlockType = Block["type"];

export interface Design {
  version: 1;
  preheader: string;
  brandColor: string;
  textColor: string;
  background: string;
  footer: string;
  blocks: Block[];
}

export interface Assets {
  logoUrl: string | null;
  companyName: string;
}

export const BLOCK_LABEL: Record<BlockType, string> = {
  logo: "Logo",
  heading: "Überschrift",
  text: "Text",
  image: "Bild",
  button: "Button",
  divider: "Trennlinie",
  spacer: "Abstand",
};

export const newBlockId = () => Math.random().toString(36).slice(2, 10);

export function newBlock(type: BlockType): Block {
  const id = newBlockId();
  switch (type) {
    case "logo":
      return { id, type, align: "center" };
    case "heading":
      return { id, type, text: "Überschrift", align: "left" };
    case "text":
      return { id, type, text: "Ihr Text …" };
    case "image":
      return { id, type, src: "", alt: "", href: "", width: 600 };
    case "button":
      return { id, type, label: "Mehr erfahren", href: "https://mueller-systems.eu/", align: "center" };
    case "divider":
      return { id, type };
    case "spacer":
      return { id, type, height: 24 };
  }
}

export function defaultDesign(companyName: string): Design {
  return {
    version: 1,
    preheader: "",
    brandColor: "#1d4ed8",
    textColor: "#1d2433",
    background: "#f3f4f6",
    footer: `${companyName || "Müller systems GmbH"}\n[Anschrift ergänzen] · info@mueller-systems.eu\nSie erhalten diesen Newsletter, weil Sie ihn bei uns abonniert haben.`,
    blocks: [
      newBlock("logo"),
      { id: newBlockId(), type: "heading", text: "Neuigkeiten von uns", align: "left" },
      {
        id: newBlockId(),
        type: "text",
        text: "Hallo {{vorname|liebe Leserin, lieber Leser}},\n\nhier steht Ihr Text. **Fett** geht mit Sternchen, Links so: [Unsere Website](https://mueller-systems.eu/).",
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

const LINK = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;

/** Einfaches Textformat: **fett**, [Linktext](https://…), Zeilen mit "- " als Aufzählung, Leerzeile = neuer Absatz. */
export function textToHtml(text: string, linkColor: string): string {
  const inline = (s: string) =>
    esc(s)
      .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
      .replace(LINK, (_m, label: string, url: string) => {
        const target = safeUrl(url.replace(/&amp;/g, "&"));
        return target ? `<a href="${esc(target)}" style="color:${linkColor}">${label}</a>` : label;
      });
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((para) => {
      const lines = para.split("\n");
      if (lines.every((l) => /^\s*[-•]\s+/.test(l))) {
        return `<ul style="margin:0 0 12px;padding-left:20px">${lines.map((l) => `<li>${inline(l.replace(/^\s*[-•]\s+/, ""))}</li>`).join("")}</ul>`;
      }
      return `<p style="margin:0 0 12px">${lines.map(inline).join("<br>")}</p>`;
    })
    .join("");
}

function textToPlain(text: string): string {
  return text.replace(/\*\*([^*\n]+)\*\*/g, "$1").replace(LINK, (_m, label: string, url: string) => (safeUrl(url) ? `${label} (${url})` : label));
}

const color = (c: string, fallback: string) => (/^#[0-9a-f]{6}$/i.test(c) ? c : fallback);

export function toMjml(design: Design, subject: string, assets: Assets): string {
  const brand = color(design.brandColor, "#1d4ed8");
  const textColor = color(design.textColor, "#1d2433");
  const background = color(design.background, "#f3f4f6");
  const parts = design.blocks.map((b) => {
    switch (b.type) {
      case "logo":
        return assets.logoUrl
          ? `<mj-image src="${esc(assets.logoUrl)}" width="240px" align="${b.align}" alt="${esc(assets.companyName)}" padding="8px 24px" />`
          : "";
      case "heading":
        return `<mj-text font-size="24px" font-weight="700" line-height="1.3" align="${b.align}" padding="12px 24px 4px">${esc(b.text)}</mj-text>`;
      case "text":
        return `<mj-text padding="8px 24px">${textToHtml(b.text, brand)}</mj-text>`;
      case "image": {
        const src = safeImageUrl(b.src);
        if (!src) return "";
        const href = safeUrl(b.href);
        const width = Math.max(50, Math.min(600, Math.round(b.width) || 600));
        return `<mj-image src="${esc(src)}" alt="${esc(b.alt)}" width="${width}px"${href ? ` href="${esc(href)}"` : ""} padding="8px 24px" />`;
      }
      case "button": {
        const href = safeUrl(b.href);
        if (!href) return "";
        return `<mj-button href="${esc(href)}" align="${b.align}" background-color="${brand}" color="#ffffff" border-radius="6px" font-size="16px" font-weight="600" inner-padding="12px 24px" padding="12px 24px">${esc(b.label)}</mj-button>`;
      }
      case "divider":
        return `<mj-divider border-color="#e5e7eb" border-width="1px" padding="12px 24px" />`;
      case "spacer":
        return `<mj-spacer height="${Math.max(4, Math.min(120, Math.round(b.height) || 24))}px" />`;
    }
  });
  const footer = esc(design.footer.trim()).replace(/\n/g, "<br>");
  return `<mjml>
  <mj-head>
    <mj-title>${esc(subject)}</mj-title>
    ${design.preheader.trim() ? `<mj-preview>${esc(design.preheader.trim())}</mj-preview>` : ""}
    <mj-attributes>
      <mj-all font-family="Arial, Helvetica, sans-serif" />
      <mj-text font-size="16px" line-height="1.5" color="${textColor}" />
    </mj-attributes>
  </mj-head>
  <mj-body background-color="${background}" width="600px">
    <mj-section background-color="#ffffff" padding="16px 0">
      <mj-column>
        ${parts.filter(Boolean).join("\n        ")}
      </mj-column>
    </mj-section>
    <mj-section padding="16px 0">
      <mj-column>
        <mj-text font-size="12px" line-height="1.5" color="#6b7280" align="center">${footer}${footer ? "<br><br>" : ""}<a href="{{unsubscribe_url}}" style="color:#6b7280">Vom Newsletter abmelden</a></mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`;
}

export function toText(design: Design): string {
  const out: string[] = [];
  for (const b of design.blocks) {
    switch (b.type) {
      case "heading":
        out.push(b.text.toUpperCase());
        break;
      case "text":
        out.push(textToPlain(b.text));
        break;
      case "image":
        if (safeImageUrl(b.src) && b.alt) out.push(`[${b.alt}]`);
        break;
      case "button":
        if (safeUrl(b.href)) out.push(`${b.label}: ${b.href.trim()}`);
        break;
      case "divider":
        out.push("----------");
        break;
      default:
        break;
    }
  }
  out.push("--", design.footer.trim(), "", "Vom Newsletter abmelden: {{unsubscribe_url}}");
  return out.join("\n\n").replace(/\n{3,}/g, "\n\n");
}

/** Hinweise vor dem Speichern/Versand (keine harten Fehler). */
export function warnings(design: Design, subject: string): string[] {
  const w: string[] = [];
  if (!subject.trim()) w.push("Betreff fehlt.");
  if (design.footer.includes("[")) w.push("Fußzeile: Anschrift ergänzen (Pflichtangabe im Newsletter).");
  for (const b of design.blocks) {
    if (b.type === "button" && !safeUrl(b.href)) w.push(`Button „${b.label}“: Link fehlt oder ist ungültig (https://…).`);
    if (b.type === "image" && !safeImageUrl(b.src)) w.push("Bild: Adresse fehlt oder beginnt nicht mit https://.");
    if (b.type === "text" && [...b.text.matchAll(LINK)].some((m) => !safeUrl(m[2]!))) w.push("Text: ein Link ist ungültig (https://…).");
  }
  return w;
}

/** Vorschau: Platzhalter mit Beispieldaten füllen. */
export function previewPersonalize(html: string): string {
  return html
    .replace(/\{\{\s*vorname\s*(?:\|[^{}]*)?\}\}/gi, "Erika")
    .replace(/\{\{\s*nachname\s*(?:\|[^{}]*)?\}\}/gi, "Musterfrau")
    .replace(/\{\{\s*email\s*(?:\|[^{}]*)?\}\}/gi, "erika@example.de")
    .replace(/\{\{unsubscribe_url\}\}/g, "#");
}
