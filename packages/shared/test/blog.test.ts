import { describe, expect, it } from "vitest";
import { blogMissing, blogSlug, cleanBlogFields, renderBlogHtml, type BlogFields } from "../src/blog.js";

describe("Blog", () => {
  it("bildet Adressen aus der Überschrift", () => {
    expect(blogSlug("Wärmepumpe & Größe: Was zählt?")).toBe("waermepumpe-groesse-was-zaehlt");
    expect(blogSlug("  –!  ")).toBe("");
    expect(blogSlug("a".repeat(79) + " bcd")).toBe("a".repeat(79));
  });

  it("wandelt einfaches Markdown um", () => {
    expect(renderBlogHtml("Einstieg\nZeile 2\n\n## Titel\n- eins\n\n- **zwei**\n\nEnde\n\n1. a\n2. b\n> Zitat")).toBe(
      "<p>Einstieg<br>Zeile 2</p>\n<h2>Titel</h2>\n<ul><li>eins</li><li><strong>zwei</strong></li></ul>\n<p>Ende</p>\n<ol><li>a</li><li>b</li></ol>\n<blockquote><p>Zitat</p></blockquote>",
    );
    expect(renderBlogHtml("# A\n### B\n---\n2 * 3 * 4")).toBe("<h2>A</h2>\n<h3>B</h3>\n<p>2 * 3 * 4</p>");
  });

  it("lässt kein fremdes HTML und keine gefährlichen Links durch", () => {
    expect(renderBlogHtml('<script>alert(1)</script> "x"')).toBe("<p>&lt;script&gt;alert(1)&lt;/script&gt; &quot;x&quot;</p>");
    expect(renderBlogHtml("[a](javascript:alert) [b](//boese.de) [c](/kontakt/)")).toBe('<p>a b <a href="/kontakt/">c</a></p>');
    expect(renderBlogHtml('[a](https://x.de/"onclick=1)')).toBe('<p><a href="https://x.de/&quot;onclick=1" target="_blank" rel="noopener">a</a></p>');
    expect(renderBlogHtml("[a](https://x.de/a_b*c*d)")).toContain('href="https://x.de/a_b*c*d"');
  });

  it("begrenzt Felder und nennt fehlende Angaben", () => {
    const f = cleanBlogFields({ title: " A \n B ", category: "Unfug", seo_title: "x".repeat(200), body: "a\r\nb", fremd: "x", image_ai: true });
    expect(f).toEqual({ title: "A B", category: "", seo_title: "x".repeat(70), body: "a\nb", image_ai: true });
    const leer = { title: "", body: "", teaser: "", image_url: "x", image_alt: "" } as BlogFields;
    expect(blogMissing(leer)).toEqual(["Überschrift", "Text", "Kurztext", "Bildbeschreibung"]);
  });
});
