/** Eingefügter Text aus Word, ChatGPT oder einer Website → einfaches Markdown (Überschriften, Listen, fett, kursiv, Links). */
export function htmlToMarkdown(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script,style,meta,link,title,svg,button").forEach((e) => e.remove());
  const wrap = (s: string, mark: string) => s.replace(/^(\s*)([\s\S]*?)(\s*)$/, (_, a: string, t: string, b: string) => (t ? `${a}${mark}${t}${mark}${b}` : a + b));
  const bold = (e: HTMLElement) => /^(b|strong)$/i.test(e.tagName) ? !/normal|400/.test(e.style.fontWeight) : /bold|[6-9]00/.test(e.style.fontWeight);

  const inline = (n: Node): string => {
    if (n.nodeType === Node.TEXT_NODE) return (n.textContent ?? "").replace(/\s+/g, " ");
    if (!(n instanceof HTMLElement) && !(n instanceof Element)) return "";
    const e = n as HTMLElement;
    if (e.tagName === "BR") return "\n";
    const inner = [...e.childNodes].map(inline).join("");
    if (e.tagName === "A") {
      const href = e.getAttribute("href") ?? "";
      return /^(https?:|mailto:|tel:)/i.test(href) && !/[()\s]/.test(href) && inner.trim() ? `[${inner.trim()}](${href})` : inner;
    }
    if (inner.includes("\n")) return inner;
    if (e.style && bold(e)) return inner.includes("**") ? inner : wrap(inner, "**");
    if (/^(i|em)$/i.test(e.tagName)) return inner.includes("*") ? inner : wrap(inner, "*");
    return inner;
  };

  const out: string[] = [];
  const push = (s: string) => {
    const t = s.replace(/[ \t]*\n[ \t]*/g, "\n").trim();
    if (t) out.push(t);
  };
  const BLOCK = "p,div,h1,h2,h3,h4,h5,h6,ul,ol,blockquote,section,article,table,pre";
  const walk = (parent: Element) => {
    let run = "";
    const flush = () => {
      push(run);
      run = "";
    };
    for (const n of parent.childNodes) {
      if (!(n instanceof Element)) {
        run += inline(n);
        continue;
      }
      const tag = n.tagName.toLowerCase();
      if (/^h[1-6]$/.test(tag)) {
        flush();
        push(`${tag <= "h2" ? "##" : "###"} ${inline(n).replace(/\*\*|\n/g, " ").trim()}`);
      } else if (tag === "ul" || tag === "ol") {
        flush();
        push([...n.querySelectorAll("li")].map((li, i) => `${tag === "ol" ? `${i + 1}.` : "-"} ${inline(li).replace(/\s*\n\s*/g, " ").trim()}`).join("\n"));
      } else if (tag === "blockquote") {
        flush();
        push(inline(n).trim().replace(/^/gm, "> "));
      } else if (tag === "tr") {
        flush();
        push([...n.children].map((c) => inline(c).trim()).join(" | "));
      } else if (n.matches(BLOCK) || n.querySelector(BLOCK)) {
        flush();
        if (n.querySelector(BLOCK)) walk(n);
        else {
          // Word schreibt Listen als Absätze mit Aufzählungszeichen.
          const t = inline(n).trim();
          push(/^[·•§o]\s{1,}\S/.test(t) && /mso-list|ListParagraph/i.test(n.outerHTML) ? t.replace(/^[·•§o]\s+/, "- ") : t);
        }
      } else run += inline(n);
    }
    flush();
  };
  walk(doc.body);
  return out.join("\n\n").replace(/^(- .*)\n\n(?=- )/gm, "$1\n");
}
