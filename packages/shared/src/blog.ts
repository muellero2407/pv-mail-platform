/** Blog der Website: Felder, Adresse und Darstellung. Vorschau im Cockpit und Website nutzen dieselbe Umwandlung. */

export const BLOG_CATEGORIES = ["Photovoltaik", "Batteriespeicher", "Wärmepumpe", "Smart Home", "Elektromobilität", "Service", "Aus dem Betrieb"] as const;

export const BLOG_LIMITS = {
  title: 120,
  category: 40,
  teaser: 300,
  body: 30_000,
  notes: 5_000,
  image_url: 300,
  image_alt: 200,
  image_prompt: 1_500,
  seo_title: 70,
  seo_description: 170,
  social_text: 1_000,
} as const;
export type BlogTextField = keyof typeof BLOG_LIMITS;
export type BlogFields = Record<BlogTextField, string> & { image_ai: boolean };

/** Inhalt, wie ihn die Website bekommt. */
export interface BlogLivePost {
  slug: string;
  title: string;
  category: string;
  teaser: string;
  html: string;
  image: { url: string; alt: string; ai: boolean } | null;
  seoTitle: string;
  seoDescription: string;
  publishedAt: string;
  updatedAt: string;
}

const MULTILINE = new Set<BlogTextField>(["body", "notes", "social_text", "image_prompt"]);

export function cleanBlogFields(input: Record<string, unknown>): Partial<BlogFields> {
  const out: Partial<BlogFields> = {};
  for (const key of Object.keys(BLOG_LIMITS) as BlogTextField[]) {
    const v = input[key];
    if (typeof v !== "string") continue;
    const text = MULTILINE.has(key) ? v.replace(/\r\n?/g, "\n") : v.replace(/\s+/g, " ").trim();
    out[key] = text.slice(0, BLOG_LIMITS[key]);
  }
  if (out.category && !(BLOG_CATEGORIES as readonly string[]).includes(out.category)) out.category = "";
  if (typeof input.image_ai === "boolean") out.image_ai = input.image_ai;
  return out;
}

export function blogSlug(title: string): string {
  return title
    .normalize("NFC")
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 80)
    .replace(/^-+|-+$/g, "");
}

/** Was vor dem Veröffentlichen noch fehlt. */
export function blogMissing(p: BlogFields): string[] {
  const missing: string[] = [];
  if (!blogSlug(p.title)) missing.push("Überschrift");
  if (!p.body.trim()) missing.push("Text");
  if (!p.teaser.trim()) missing.push("Kurztext");
  if (p.image_url && !p.image_alt.trim()) missing.push("Bildbeschreibung");
  return missing;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const emphasis = (s: string) =>
  esc(s)
    .replace(/\*\*(\S(?:.*?\S)?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(\S(?:.*?\S)?)\*/g, "<em>$1</em>");

function inline(s: string): string {
  let out = "";
  let last = 0;
  for (const m of s.matchAll(/\[([^\]\n]+)\]\(([^()\s]+)\)/g)) {
    const [all, label, url] = m as unknown as [string, string, string];
    out += emphasis(s.slice(last, m.index));
    const external = /^https?:\/\//i.test(url);
    if (external || /^(\/(?!\/)|mailto:|tel:)/i.test(url)) {
      out += `<a href="${esc(url)}"${external ? ' target="_blank" rel="noopener"' : ""}>${emphasis(label)}</a>`;
    } else out += emphasis(label);
    last = m.index + all.length;
  }
  return out + emphasis(s.slice(last));
}

/** Einfaches Markdown (Überschriften, Listen, Zitate, fett, kursiv, Links) → HTML. Alles andere wird maskiert, kein fremdes HTML. */
export function renderBlogHtml(markdown: string): string {
  const out: string[] = [];
  let kind: "p" | "ul" | "ol" | "blockquote" | null = null;
  let lines: string[] = [];
  const flush = () => {
    if (kind === "p") out.push(`<p>${lines.join("<br>")}</p>`);
    else if (kind === "blockquote") out.push(`<blockquote><p>${lines.join("<br>")}</p></blockquote>`);
    else if (kind) out.push(`<${kind}>${lines.map((l) => `<li>${l}</li>`).join("")}</${kind}>`);
    kind = null;
    lines = [];
  };
  const add = (k: NonNullable<typeof kind>, text: string) => {
    if (kind !== k) flush();
    kind = k;
    lines.push(inline(text));
  };
  let blank = false;
  for (const raw of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line) {
      // Leerzeilen zwischen Listenpunkten trennen die Liste nicht.
      if (kind !== "ul" && kind !== "ol") flush();
      blank = true;
      continue;
    }
    let m: RegExpExecArray | null;
    if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
      flush();
      const tag = m[1]!.length <= 2 ? "h2" : "h3";
      out.push(`<${tag}>${inline(m[2]!)}</${tag}>`);
    } else if (/^([-*_])\1{2,}$/.test(line)) flush();
    else if ((m = /^[-*•]\s+(.*)$/.exec(line))) add("ul", m[1]!);
    else if ((m = /^\d{1,3}[.)]\s+(.*)$/.exec(line))) add("ol", m[1]!);
    else if ((m = /^>\s?(.*)$/.exec(line))) add("blockquote", m[1]!);
    else {
      if (blank) flush();
      add("p", line);
    }
    blank = false;
  }
  flush();
  return out.join("\n");
}
