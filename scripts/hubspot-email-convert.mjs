// Einmalige Umwandlung exportierter HubSpot-Mails (HTML) in Newsletter-Entwürfe (Design v2), Dezember 2026.
// NICHT Teil der Plattform; läuft nur in der Claude-Sitzung. Nach dem Import zusammen mit
// apps/admin/src/newsletter/BundleImport.tsx und POST /api/admin/assets/import-url löschen.
// Vorbereitung (eigener Ordner): npm i linkedom@0.18 · Aufruf: node hubspot-email-convert.mjs <ausgabe.json> <datei1.html> [...]
import { parseHTML } from "linkedom";
import fs from "node:fs";
import path from "node:path";

const out = process.argv[2];
const files = process.argv.slice(3);
let n = 0;
const id = () => `hs${(++n).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const DROP_PARAMS = /^(utm_source|utm_medium|utm_campaign|utm_content|utm_term|_hsenc|_hsmi|hsctatracking|__hstc|__hssc|__hsfp|hsa_.*)$/i;
function cleanUrl(raw) {
  if (!raw) return "";
  try {
    const u = new URL(raw.trim());
    if (!/^https?:$|^mailto:$|^tel:$/.test(u.protocol)) return "";
    for (const k of [...u.searchParams.keys()]) if (DROP_PARAMS.test(k)) u.searchParams.delete(k);
    return u.toString();
  } catch {
    return "";
  }
}

const NBSP = /[ ͏­​‌‍﻿]/g;
const textOf = (el) => (el.textContent ?? "").replace(NBSP, " ").replace(/\s+/g, " ").trim();
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** Inline-Inhalt → erlaubtes HTML (strong/em/u/a/br). */
function inline(node) {
  let html = "";
  for (const ch of node.childNodes) {
    if (ch.nodeType === 3) {
      html += esc(ch.textContent.replace(NBSP, " "));
      continue;
    }
    if (ch.nodeType !== 1) continue;
    const tag = ch.tagName.toLowerCase();
    const style = (ch.getAttribute("style") ?? "").toLowerCase();
    let inner = inline(ch);
    if (tag === "br") {
      html += "<br>";
      continue;
    }
    if (tag === "a") {
      const href = cleanUrl(ch.getAttribute("href"));
      html += href && inner.trim() ? `<a href="${esc(href)}">${inner}</a>` : inner;
      continue;
    }
    const bold = tag === "strong" || tag === "b" || /font-weight:\s*(bold|[6-9]00)/.test(style) || /background-color:\s*#6fc724/.test(style);
    const italic = tag === "em" || tag === "i" || /font-style:\s*italic/.test(style);
    const under = tag === "u";
    if (bold && inner.trim()) inner = `<strong>${inner}</strong>`;
    if (italic && inner.trim()) inner = `<em>${inner}</em>`;
    if (under && inner.trim()) inner = `<u>${inner}</u>`;
    html += inner;
  }
  return html.replace(/<\/strong>(\s*)<strong>/g, "$1").replace(/<strong>(\s*)<\/strong>/g, "$1");
}

const isGreen = (el) => /#6fc724/i.test(el.outerHTML.slice(0, 400));
const fontSize = (el) => {
  const m = [...el.outerHTML.matchAll(/font-size:\s*(\d+)px/gi)].map((x) => Number(x[1]));
  return m.length ? Math.max(...m) : 0;
};

/** Rich-Text-Modul → Blöcke (Überschriften und Textabschnitte). */
function richText(root, blocks) {
  let paras = [];
  const flush = () => {
    const html = paras.join("");
    if (html.replace(/<[^>]+>/g, "").trim()) blocks.push({ id: id(), type: "text", html, align: "left" });
    paras = [];
  };
  const pending = []; // Überschriften-Teile über mehrere Absätze
  const flushHeading = () => {
    if (!pending.length) return;
    blocks.push({ id: id(), type: "heading", text: pending.join(" ").replace(/\s+/g, " ").trim(), align: "left", size: pending.big ? "large" : "medium", color: null });
    pending.length = 0;
    pending.big = false;
  };
  const visit = (el) => {
    for (const ch of el.children) {
      const tag = ch.tagName.toLowerCase();
      const txt = textOf(ch);
      if (tag === "div" && [...ch.children].some((c) => /^(p|ul|ol|div|h\d)$/i.test(c.tagName))) {
        visit(ch);
        continue;
      }
      // Kleine h3–h6 (≤ 18 px) und sehr lange „Überschriften“ sind in HubSpot nur formatierter Fließtext
      const asLine = /^h[3-6]$/.test(tag) && fontSize(ch) > 0 && fontSize(ch) <= 18;
      const tooLong = /^h[1-6]$/.test(tag) && txt.length > 100;
      if (/^h[1-6]$/.test(tag) && !asLine && !tooLong) {
        if (!txt) continue;
        flush();
        pending.push(txt);
        pending.big = tag === "h1" || tag === "h2";
        flushHeading();
        continue;
      }
      if (tag === "ul" || tag === "ol") {
        flushHeading();
        const items = [...ch.querySelectorAll("li")].map((li) => inline(li).trim()).filter(Boolean);
        if (items.length) paras.push(`<${tag}>${items.map((i) => `<li>${i}</li>`).join("")}</${tag}>`);
        continue;
      }
      if (!txt) {
        flushHeading();
        paras.lastWasLine = false;
        continue;
      }
      // Grüner, großer, fetter Absatz = Zwischenüberschrift (HubSpot-Stil)
      const looksHeading = !asLine && !tooLong && isGreen(ch) && fontSize(ch) >= 20 && txt.length <= 100;
      if (looksHeading) {
        flush();
        pending.push(txt);
        if (fontSize(ch) >= 26) pending.big = true;
        continue;
      }
      flushHeading();
      let html = inline(ch).trim();
      if ((asLine && /font-weight:\s*bold/i.test(ch.getAttribute("style") ?? "")) || tooLong) html = `<strong>${html}</strong>`;
      // Verlorene HubSpot-Personalisierung: „Hallo ,“ → Vorname mit Ersatz
      html = html.replace(/^(Hallo|Hi|Hey|Liebe[r]?|Guten Tag)\s*,+/i, "$1 {{vorname|zusammen}},");
      // HubSpot setzt Zeilen wie die Grußformel als <div> → eng untereinander (ein Absatz mit Zeilenumbrüchen)
      html = html.replace(/(<br>\s*)+(<\/strong>)?$/, "$2");
      const lineLike = tag === "div" || asLine;
      if (lineLike && paras.length && paras.at(-1).endsWith("</p>") && paras.lastWasLine) paras[paras.length - 1] = paras.at(-1).replace(/<\/p>$/, `<br>${html}</p>`);
      else paras.push(`<p>${html}</p>`);
      paras.lastWasLine = lineLike;
    }
  };
  visit(root);
  flushHeading();
  flush();
}

function convert(file) {
  const raw = fs.readFileSync(file, "utf8");
  const { document } = parseHTML(raw);
  const title = (document.querySelector("title")?.textContent ?? path.basename(file, ".html")).trim();
  const preheader = textOf(document.querySelector("#preview_text") ?? { textContent: "" }).slice(0, 200);
  const blocks = [];
  const notes = [];
  const sections = [...document.querySelectorAll(".hse-section")];
  sections.forEach((sec, si) => {
    const isFooter = !!sec.querySelector(".hse-footer, .hs_cos_wrapper_type_social_module, [data-unsubscribe]");
    if (isFooter) return;
    for (const mod of sec.querySelectorAll(".hs_cos_wrapper_type_module")) {
      if (mod.parentElement?.closest(".hs_cos_wrapper_type_module")) continue;
      const rt = mod.querySelector(".hs_cos_wrapper_type_rich_text");
      if (rt) {
        richText(rt, blocks);
        continue;
      }
      const img = mod.querySelector("table.hse-image-wrapper img");
      if (img) {
        const alt = (img.getAttribute("alt") ?? "").trim();
        const src = img.getAttribute("src") ?? "";
        // Logo im Kopf und Signet über der Fußzeile kommen aus unserer Markenvorlage
        if ((si === 0 && /logo/i.test(alt)) || /signet/i.test(alt)) continue;
        const w = Number(img.getAttribute("width")) || 600;
        const a = img.closest("a");
        blocks.push({
          id: id(),
          type: "image",
          src,
          // Dateinamen sind keine Bildbeschreibung
          alt: /\d{4}|foto|design ohne titel|\.(png|jpe?g|gif)|cmyk|^img|^bild\d/i.test(alt) ? "" : alt.replace(/[_]+/g, " ").replace(/\s+/g, " ").trim(),
          href: cleanUrl(a?.getAttribute("href")),
          width: Math.max(20, Math.min(100, Math.round((w / 600) * 100 / 5) * 5)),
          align: "center",
        });
        continue;
      }
      const btn = mod.querySelector("a");
      if (btn && mod.querySelector("td[bgcolor], td[style*='border-radius']")) {
        const label = textOf(btn).replace(/^(\p{Extended_Pictographic})(?=\S)/u, "$1 ");
        const href = cleanUrl(btn.getAttribute("href"));
        if (label) blocks.push({ id: id(), type: "button", label, href, align: "center", color: null });
        continue;
      }
      const t = textOf(mod);
      if (t) notes.push(`Unbekanntes Modul übersprungen: „${t.slice(0, 60)}“`);
    }
  });
  return { name: `HubSpot – ${title}`.slice(0, 200), subject: title.slice(0, 200), design: { version: 2, preheader, header: true, blocks }, _notes: notes, _file: path.basename(file) };
}

const items = files.map(convert);
for (const it of items) {
  console.log(`${it._file}: ${it.design.blocks.length} Bausteine (${it.design.blocks.map((b) => b.type[0]).join("")})${it._notes.length ? " · " + it._notes.join("; ") : ""}`);
}
fs.writeFileSync(out, JSON.stringify({ kind: "pv-newsletter-import", version: 1, items: items.map(({ _notes, _file, ...rest }) => rest) }, null, 1));
